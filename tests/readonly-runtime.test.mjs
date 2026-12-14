import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, symlink, chmod, rm, access, copyFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { resolveMcpEnvironment, createSerialToolQueue } from "../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/readonly-runtime.mjs";
import { stringifyYaml } from "../plugins/kintone-env-steward/skills/kintone-env-steward/scripts/yaml-lite.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const scripts = path.join(root, "plugins/kintone-env-steward/skills/kintone-env-steward/scripts");
const environment = (method = "password") => ({ id: "development", label: "Development", baseUrl: "https://development.example.test/", accessMode: "read-only", appScope: ["*"], credentialRef: { method, usernameEnv: "DEV_USER", passwordEnv: "DEV_PASS", apiTokenEnv: "DEV_TOKEN", pfxFilePathEnv: "DEV_PFX", pfxPasswordEnv: "DEV_PFX_PASS" } });
const injected = { DEV_USER: "synthetic-user", DEV_PASS: "synthetic-password-sentinel", DEV_TOKEN: "synthetic-token", DEV_PFX: "/synthetic.pfx", DEV_PFX_PASS: "synthetic-pfx-password" };

test("each auth mode uses only its complete configured source and sanitizes the child", () => {
  const expected = {
    password: { KINTONE_USERNAME: injected.DEV_USER, KINTONE_PASSWORD: injected.DEV_PASS },
    "api-token": { KINTONE_API_TOKEN: injected.DEV_TOKEN },
    "client-certificate-password": { KINTONE_USERNAME: injected.DEV_USER, KINTONE_PASSWORD: injected.DEV_PASS, KINTONE_PFX_FILE_PATH: injected.DEV_PFX, KINTONE_PFX_FILE_PASSWORD: injected.DEV_PFX_PASS },
  };
  for (const [method, auth] of Object.entries(expected)) {
    const other = { ...environment(), id: "production", credentialRef: { method: "password", usernameEnv: "PROD_USER", passwordEnv: "PROD_PASS" } };
    const resolved = resolveMcpEnvironment([environment(method), other], "development", { ...injected, PATH: "/test/bin", PROD_USER: "other", PROD_PASS: "other", KINTONE_ARBITRARY: "stale", KINTONE_API_TOKEN: "stale", KINTONE_USERNAME: "stale", KINTONE_BASE_URL: "https://development.example.test" });
    assert.deepEqual(resolved, { kind: "ready", env: { PATH: "/test/bin", KINTONE_BASE_URL: "https://development.example.test", ...auth } });
  }
});

test("injection is all-or-nothing and never merges local or cross-target credentials", () => {
  const env = environment();
  assert.deepEqual(resolveMcpEnvironment([env], env.id, {}), { kind: "legacy-required" });
  const legacy = { username: "local-user", password: "local-password" };
  assert.equal(resolveMcpEnvironment([env], env.id, {}, legacy).env.KINTONE_USERNAME, "local-user");
  for (const values of [{ DEV_USER: "injected" }, { DEV_USER: "", DEV_PASS: "valid" }, { DEV_TOKEN: "wrong-mode-only" }]) {
    assert.throws(() => resolveMcpEnvironment([env], env.id, values, legacy), /incomplete/);
  }
  assert.equal(resolveMcpEnvironment([env], env.id, injected, legacy).env.KINTONE_USERNAME, injected.DEV_USER);
  assert.deepEqual(resolveMcpEnvironment([env], env.id, { PROD_USER: "other", PROD_PASS: "other", KINTONE_USERNAME: "stale", KINTONE_PASSWORD: "stale" }), { kind: "legacy-required" });
});

test("invalid target, URL and reference boundaries fail before connection", () => {
  const env = environment();
  for (const method of ["password", "api-token", "client-certificate-password"]) {
    assert.throws(() => resolveMcpEnvironment([{ ...env, credentialRef: { method } }], env.id, {}, { username: "valid", password: "valid", apiToken: "valid", pfxFilePath: "valid", pfxPassword: "valid" }), /references/);
  }
  for (const entries of [[], [env, env]]) assert.throws(() => resolveMcpEnvironment(entries, env.id, injected));
  for (const baseUrl of ["http://development.example.test", "https://user:pass@development.example.test", "https://development.example.test/path", "https://development.example.test/?a=b", "https://development.example.test/#hash"]) {
    assert.throws(() => resolveMcpEnvironment([{ ...env, baseUrl }], env.id, injected));
  }
  for (const baseUrl of ["", "https://production.example.test", "https://development.example.test/path"]) assert.throws(() => resolveMcpEnvironment([env], env.id, { ...injected, KINTONE_BASE_URL: baseUrl }));
  for (const method of ["unknown", "constructor", "toString", "__proto__"]) {
    assert.throws(() => resolveMcpEnvironment([{ ...env, credentialRef: { method } }], env.id, injected), /Unsupported credential method/);
  }
  for (const credentialRef of [ { method: "password", usernameEnv: "bad-name" }, { method: "password", usernameEnv: "SAME", passwordEnv: "SAME" }]) assert.throws(() => resolveMcpEnvironment([{ ...env, credentialRef }], env.id, injected));
});

test("one shared FIFO queue spaces starts across phases and recovers ordinary errors", async () => {
  let now = 0, active = 0, maxActive = 0;
  const starts = [];
  const queue = createSerialToolQueue({ clock: { now: () => now, sleep: async (ms) => { now += ms; } } });
  const jobs = ["inventory", "configuration", "deployment"].map((phase, index) => queue(async () => {
    starts.push([phase, now]);
    maxActive = Math.max(maxActive, ++active);
    await Promise.resolve();
    now += index === 0 ? 1500 : 100;
    active -= 1;
    if (index === 1) throw new Error("ordinary");
    return phase;
  }));
  const results = await Promise.allSettled(jobs);
  assert.equal(maxActive, 1);
  assert.deepEqual(starts, [["inventory", 0], ["configuration", 1500], ["deployment", 2500]]);
  assert.deepEqual(results.map(({ status }) => status), ["fulfilled", "rejected", "fulfilled"]);
});

for (const code of ["rate-limited", "timeout", "transport-failed"]) test(`${code} stops queued and future tool calls without retry`, async () => {
  let calls = 0;
  const queue = createSerialToolQueue({ clock: { now: () => 0, sleep: async () => {} } });
  const terminal = Object.assign(new Error("safe interruption"), { code });
  const first = queue(async () => { calls += 1; throw terminal; });
  const waiting = queue(async () => { calls += 1; });
  await Promise.all([assert.rejects(first, { code }), assert.rejects(waiting, { code })]);
  await assert.rejects(queue(async () => { calls += 1; }), { code });
  assert.equal(calls, 1);
});

async function runFixture(t, scenario, { analyze = false, legacy, noInjection = false, envPatch = {} } = {}) {
  const workspace = await mkdtemp(path.join(tmpdir(), "kintone-readonly-test-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const configDir = path.join(workspace, ".kintone-env-steward");
  const bin = path.join(workspace, "bin");
  await mkdir(configDir); await mkdir(bin);
  const fixture = path.join(root, "tests/fixtures/readonly-mcp.mjs");
  const executable = path.join(bin, "readonly-mcp.mjs");
  await copyFile(fixture, executable);
  await chmod(executable, 0o755);
  await symlink(executable, path.join(bin, "npx"));
  await writeFile(path.join(configDir, "environments.yaml"), stringifyYaml({ engagement: { artifactRoot: "outputs" }, environments: [environment()] }));
  if (legacy) await writeFile(path.join(configDir, "credentials.local.json"), JSON.stringify({ version: "1.0", credentials: { development: legacy } }));
  const childEnv = { ...process.env };
  for (const key of Object.keys(childEnv)) if (key.startsWith("KINTONE_")) delete childEnv[key];
  for (const key of Object.keys(injected)) delete childEnv[key];
  Object.assign(childEnv, { ...(noInjection ? {} : injected), ...envPatch, PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_SCENARIO: scenario, FAKE_ENV_PATH: path.join(workspace, "child-env.json"), FAKE_CALL_PATH: path.join(workspace, "calls.jsonl"), KINTONE_API_TOKEN: "stale-sentinel-token" });
  const script = analyze ? "analyze-environment.mjs" : "collect-readonly-snapshot.mjs";
  const args = [path.join(scripts, script), "--environment", "development", "--workspace", workspace, "--concurrency", "4"];
  if (!analyze) args.push("--output", "outputs/result");
  if (scenario === "timeout") {
    const preload = path.join(workspace, "short-test-timeout.mjs");
    await writeFile(preload, `const original = globalThis.setTimeout; globalThis.setTimeout = (callback, milliseconds, ...args) => original(callback, milliseconds === 90000 ? 25 : milliseconds, ...args);`);
    args.unshift("--import", preload);
  }
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { env: childEnv });
    let stdout = "", stderr = "";
    child.stdout.on("data", (data) => { stdout += data; }); child.stderr.on("data", (data) => { stderr += data; });
    child.on("error", reject); child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  const snapshotPath = result.stdout.match(/Snapshot: (.+)/)?.[1];
  const snapshotText = snapshotPath ? await readFile(snapshotPath, "utf8") : "";
  const runText = snapshotPath ? await readFile(path.join(path.dirname(snapshotPath), "run.json"), "utf8") : "";
  for (const secret of [...Object.values(injected), "stale-sentinel-token"]) assert.ok(!`${result.stdout}${result.stderr}${snapshotText}${runText}`.includes(secret), `safe outputs omit synthetic credential`);
  let calls = [];
  try { calls = (await readFile(childEnv.FAKE_CALL_PATH, "utf8")).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)); } catch {}
  const allowed = new Set(["kintone-get-app", "kintone-get-apps", "kintone-get-form-fields", "kintone-get-form-layout", "kintone-get-process-management", "kintone-get-app-deploy-status", "kintone-get-general-settings"]);
  assert.ok(calls.every(({ name }) => allowed.has(name)));
  for (let index = 1; index < calls.length; index++) assert.ok(calls[index].start - calls[index - 1].start >= 980, "real CLI tool starts respect the one second budget within clock observation tolerance");
  return { ...result, workspace, calls, snapshot: snapshotText && JSON.parse(snapshotText), run: runText && JSON.parse(runText) };
}

test("analyze CLI connects with complete injection and no legacy file", async (t) => {
  const result = await runFixture(t, "empty", { analyze: true });
  assert.equal(result.code, 0, result.stderr);
  await assert.rejects(access(path.join(result.workspace, ".kintone-env-steward/credentials.local.json")));
  assert.equal(result.snapshot.sources[0].status, "complete");
  assert.equal(result.calls.length, 1);
  const childEnv = JSON.parse(await readFile(path.join(result.workspace, "child-env.json")));
  assert.equal(childEnv.KINTONE_PASSWORD, injected.DEV_PASS);
  assert.ok(!("KINTONE_API_TOKEN" in childEnv));
  assert.ok(!("DEV_PASS" in childEnv));
  assert.match(result.stdout, /Report site:/);
});

for (const [scenario, expectedCalls] of [["inventory429", 2], ["configuration429", 3], ["plain429", 3], ["blank429", 3], ["deployment429", 6]]) test(`${scenario} preserves partial evidence and prevents further requests`, async (t) => {
  const result = await runFixture(t, scenario);
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, expectedCalls);
  assert.equal(result.run.interruption, "rate-limited");
  assert.equal(result.snapshot.sources[0].status, "partial");
  assert.ok(result.snapshot.unknowns.some(({ code }) => code === "rate-limited"));
  assert.equal(result.snapshot.assets.apps.length, scenario === "inventory429" ? 100 : 1);
  assert.equal(result.run.inventoryComplete, scenario !== "inventory429");
  assert.equal(result.run.deploymentComplete, false);
  if (scenario === "configuration429") {
    assert.deepEqual(result.snapshot.configurations["1"].fields, { properties: {} });
    assert.equal(result.run.resources.find(({ key }) => key.startsWith("mcp:kintone-get-form-fields:")).status, "complete");
    assert.equal(result.run.resources.find(({ key }) => key.startsWith("mcp:kintone-get-process-management:")).status, "not-collected");
  }
});

test("ordinary tool failure remains unknown and later configuration and deployment proceed", async (t) => {
  const result = await runFixture(t, "permission");
  assert.equal(result.code, 0);
  assert.equal(result.calls.length, 6);
  assert.equal(result.snapshot.configurations["1"].layout, null);
  assert.deepEqual(result.snapshot.configurations["1"].general, {});
  assert.equal(result.snapshot.deployment.apps.length, 1);
  assert.equal(result.run.interruption, null);
});

test("partial injection rejects before MCP even when a valid local store exists", async (t) => {
  const result = await runFixture(t, "empty", { legacy: { username: "local", password: "local" }, envPatch: { DEV_PASS: "" } });
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 0);
  await assert.rejects(access(path.join(result.workspace, "child-env.json")));
});


test("tool timeout preserves a partial snapshot and dispatches no later request", async (t) => {
  const result = await runFixture(t, "timeout");
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 2);
  assert.equal(result.run.interruption, "timeout");
  assert.equal(result.snapshot.sources[0].status, "partial");
  assert.equal(result.snapshot.configurations["1"].fields, null);
  assert.ok(result.snapshot.unknowns.some(({ code }) => code === "timeout"));
});


test("child exit after initialization halts subsequent requests and preserves evidence", async (t) => {
  const result = await runFixture(t, "transport-exit");
  assert.equal(result.code, 1);
  assert.equal(result.calls.length, 1);
  assert.equal(result.run.interruption, "transport-failed");
  assert.equal(result.snapshot.assets.apps.length, 1);
  assert.equal(result.snapshot.sources[0].status, "partial");
  assert.ok(result.snapshot.unknowns.some(({ code }) => code === "transport-failed"));
});


test("legacy fallback uses the selected local entry only when injection is absent", async (t) => {
  const result = await runFixture(t, "empty", { noInjection: true, legacy: { username: "local-synthetic-user", password: "local-synthetic-password" } });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls.length, 1);
  const childEnv = JSON.parse(await readFile(path.join(result.workspace, "child-env.json")));
  assert.equal(childEnv.KINTONE_USERNAME, "local-synthetic-user");
  assert.equal(childEnv.KINTONE_PASSWORD, "local-synthetic-password");
});

test("missing injection and local credentials fail safely before starting MCP", async (t) => {
  const result = await runFixture(t, "empty", { noInjection: true });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /local credential store is unavailable/);
  await assert.rejects(access(path.join(result.workspace, "child-env.json")));
});
