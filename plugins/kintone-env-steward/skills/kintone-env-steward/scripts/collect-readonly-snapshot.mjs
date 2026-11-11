#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { parseYaml } from "./yaml-lite.mjs";
import { resolveMcpEnvironment, createSerialToolQueue } from "./readonly-runtime.mjs";

const MCP_PACKAGE = "@kintone/mcp-server@1.9.0";
const ALLOWED_TOOLS = new Set([
  "kintone-get-app",
  "kintone-get-apps",
  "kintone-get-form-fields",
  "kintone-get-form-layout",
  "kintone-get-process-management",
  "kintone-get-app-deploy-status",
  "kintone-get-general-settings",
]);
const CONFIG_TOOLS = {
  fields: ["kintone-get-form-fields", (app) => ({ app, lang: "user" })],
  layout: ["kintone-get-form-layout", (app) => ({ app })],
  process: ["kintone-get-process-management", (app) => ({ app, lang: "user" })],
  general: ["kintone-get-general-settings", (app) => ({ app, lang: "user" })],
};

const args = process.argv.slice(2);
function option(name) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}

const workspace = path.resolve(option("--workspace") ?? process.cwd());
const environmentId = option("--environment");
const requestedOutput = option("--output");
const concurrency = Number(option("--concurrency") ?? "1");
if (!environmentId || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
  console.error(
    "Usage: collect-readonly-snapshot.mjs --environment <id> [--workspace <dir>] [--output <dir>] [--concurrency 1-10]",
  );
  process.exit(2);
}

function ensureInsideWorkspace(target, label) {
  const resolved = path.resolve(target);
  const boundary = `${workspace}${path.sep}`;
  if (resolved !== workspace && !resolved.startsWith(boundary)) {
    throw new Error(`${label} must stay inside the active workspace`);
  }
  return resolved;
}

function chunk(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function extractStructured(result) {
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.find(({ type }) => type === "text")?.text;
  if (!text) return result;
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

function safeMcpError(payload, fallbackCode = "tool-failed") {
  const data = payload?.structuredContent ?? payload;
  const status = data?.status ?? data?.statusCode ?? data?.httpStatus ?? data?.error?.status ?? data?.error?.statusCode ?? data?.data?.status;
  const text = typeof payload?.message === "string" ? payload.message :
    payload?.content?.filter(({ type }) => type === "text").map(({ text }) => text).join("\n") ?? "";
  const limited = Number(status) === 429 || /(?:\[429\]|\b(?:HTTP|status(?:Code)?)\s*[:=]?\s*429\b|^\s*429:(?:\s|$))/im.test(text);
  const code = limited ? "rate-limited" : fallbackCode;
  const messages = {
    "rate-limited": "kintone rate limit reached; collection stopped without retry",
    timeout: "MCP request timed out; collection stopped to prevent overlapping requests",
    "tool-failed": "MCP read tool failed; evidence is unknown",
    "transport-failed": "Official MCP transport failed; collection stopped",
  };
  return Object.assign(new Error(messages[code]), { code });
}

function isTerminal(error) {
  return ["rate-limited", "timeout", "transport-failed"].includes(error.code);
}

function startMcp(childEnvironment) {
  const command = process.platform === "win32" ? "cmd.exe" : "npx";
  const childArgs =
    process.platform === "win32"
      ? ["/d", "/s", "/c", `npx -y ${MCP_PACKAGE}`]
      : ["-y", MCP_PACKAGE];
  const child = spawn(command, childArgs, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env: childEnvironment,
  });

  let buffer = "";
  let nextId = 1;
  let transportError;
  const pending = new Map();

  child.stderr.resume();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (value) => {
    buffer += value;
    while (buffer.includes("\n")) {
      const newline = buffer.indexOf("\n");
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const waiter = pending.get(message.id);
      if (!waiter) continue;
      clearTimeout(waiter.timer);
      pending.delete(message.id);
      if (message.error) waiter.reject(safeMcpError(message.error));
      else waiter.resolve(message.result);
    }
  });
  function failTransport() {
    transportError ??= safeMcpError(null, "transport-failed");
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(transportError);
    }
    pending.clear();
  }
  child.on("exit", failTransport);
  child.on("error", failTransport);
  child.stdin.on("error", failTransport);

  function send(message) {
    child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  function request(method, params = {}, timeoutMs = 60_000) {
    if (transportError) return Promise.reject(transportError);
    const id = nextId++;
    send({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(safeMcpError(null, "timeout"));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
    });
  }
  const schedule = createSerialToolQueue();
  async function callTool(name, toolArguments) {
    if (!ALLOWED_TOOLS.has(name)) {
      throw new Error("Tool is outside the Steward read allowlist");
    }
    return schedule(async () => {
      const result = await request("tools/call", { name, arguments: toolArguments }, 90_000);
      if (result?.isError) throw safeMcpError(result);
      return extractStructured(result);
    });
  }
  async function initialize() {
    await request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: {
        name: "kintone-env-steward-readonly-collector",
        version: "0.0.17",
      },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
    const listed = await request("tools/list");
    const available = new Set(listed.tools.map(({ name }) => name));
    return available;
  }
  function close() {
    child.stdin.end();
    child.kill();
  }
  return { initialize, callTool, close };
}

async function collectApps(callTool, appScope, state) {
  if (!appScope.includes("*")) {
    for (const ids of chunk(appScope, 100)) {
      const page = await callTool("kintone-get-apps", { ids, limit: 100 });
      state.apps.push(...(page.apps ?? []));
    }
    const returned = new Set(state.apps.map(({ appId }) => String(appId)));
    for (const appId of appScope.filter((id) => !returned.has(id))) {
      state.unknowns.push({ appId, source: "app-inventory", error: "Configured App ID was not returned by kintone-get-apps" });
    }
  } else {
    for (let offset = 0; ; offset += 100) {
      const page = await callTool("kintone-get-apps", { offset, limit: 100 });
      const received = page.apps ?? [];
      state.apps.push(...received);
      console.log(`Inventory: ${state.apps.length} App(s)`);
      if (received.length < 100) break;
    }
  }
  state.inventoryComplete = true;
}

async function collectDeployment(callTool, appIds, state) {
  for (const apps of chunk(appIds, 300)) {
    try {
      const response = await callTool("kintone-get-app-deploy-status", { apps });
      state.deployment.apps.push(...(response.apps ?? []));
    } catch (error) {
      if (isTerminal(error)) throw error;
      state.unknowns.push({ source: "deployment", error: error.message });
    }
  }
  state.deploymentComplete = true;
}

async function main() {
  const configPath = path.join(workspace, ".kintone-env-steward", "environments.yaml");
  const credentialsPath = path.join(
    workspace,
    ".kintone-env-steward",
    "credentials.local.json",
  );
  const config = parseYaml(await readFile(configPath, "utf8"));
  let resolved = resolveMcpEnvironment(config.environments, environmentId, process.env);
  const environment = config.environments.find(({ id }) => id === environmentId);
  if (!["read-only", "read-write"].includes(environment.accessMode)) {
    throw new Error("Unsupported access boundary");
  }
  if (resolved.kind === "legacy-required") {
    let credentialStore;
    try { credentialStore = JSON.parse(await readFile(credentialsPath, "utf8")); }
    catch { throw new Error("No injected credentials; local credential store is unavailable or invalid"); }
    if (credentialStore.version !== "1.0") throw new Error("Unsupported local credential store version");
    resolved = resolveMcpEnvironment(config.environments, environmentId, process.env,
      credentialStore.credentials?.[environmentId] ?? {});
  }

  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const artifactRoot = ensureInsideWorkspace(
    path.resolve(workspace, config.engagement.artifactRoot),
    "engagement.artifactRoot",
  );
  const outputDir = ensureInsideWorkspace(
    requestedOutput
      ? path.resolve(workspace, requestedOutput)
      : path.join(artifactRoot, runId),
    "snapshot output",
  );

  const mcp = startMcp(resolved.env);
  try {
    console.log(`Environment: ${environment.id} (${environment.label})`);
    console.log(`Boundary: ${environment.accessMode}; records: not collected`);
    const available = await mcp.initialize();
    const requiredTools = new Set([
      "kintone-get-apps",
      ...Object.values(CONFIG_TOOLS).map(([name]) => name),
      "kintone-get-app-deploy-status",
    ]);
    const missingTools = [...requiredTools].filter((name) => !available.has(name));
    if (missingTools.length) {
      throw new Error(
        `Official MCP did not register required read tools: ${missingTools.join(", ")}`,
      );
    }

    const state = {
      apps: [], configurations: {}, deployment: { apps: [] }, unknowns: [],
      inventoryComplete: false, deploymentComplete: false, completed: 0,
    };
    let interrupted;
    try {
      await collectApps(mcp.callTool, environment.appScope, state);
      for (const batch of chunk(state.apps, concurrency)) {
        let terminal;
        await Promise.all(batch.map(async ({ appId }) => {
          const config = {};
          state.configurations[String(appId)] = config;
          for (const [key, [name, makeArguments]] of Object.entries(CONFIG_TOOLS)) {
            if (terminal) break;
            try { config[key] = await mcp.callTool(name, makeArguments(String(appId))); }
            catch (error) {
              config[key] = null;
              state.unknowns.push({ appId: String(appId), source: key, error: error.message });
              if (isTerminal(error)) { terminal = error; break; }
            }
          }
          if (Object.keys(config).length === Object.keys(CONFIG_TOOLS).length) state.completed += 1;
        }));
        if (terminal) throw terminal;
        console.log(`Schema: ${state.completed}/${state.apps.length} App(s)`);
      }
      await collectDeployment(mcp.callTool, state.apps.map(({ appId }) => String(appId)), state);
    } catch (error) {
      if (!isTerminal(error)) throw error;
      interrupted = error;
      state.unknowns.push({ source: "collection", code: error.code, error: error.message });
    }
    if (!state.inventoryComplete) state.unknowns.push({ source: "app-inventory", error: "Inventory interrupted; additional visible Apps and pagination coverage are unknown" });
    for (const { appId } of state.apps) {
      const config = state.configurations[String(appId)] ??= {};
      for (const key of Object.keys(CONFIG_TOOLS)) {
        if (!Object.hasOwn(config, key)) {
          config[key] = null;
          state.unknowns.push({ appId: String(appId), source: key, error: "Not collected after interruption; evidence is unknown" });
        }
      }
    }
    if (!state.deploymentComplete) state.unknowns.push({ source: "deployment", error: "Deployment coverage interrupted; omitted evidence is unknown" });
    const { apps, configurations, deployment, unknowns, completed } = state;
    const status = unknowns.length ? "partial" : "complete";
    const snapshot = {
      schema_version: "0.2",
      run_id: runId,
      collected_at: new Date().toISOString(),
      target: {
        environment_id: environment.id,
        alias: environment.label,
        base_url: environment.baseUrl,
        access_mode: environment.accessMode,
        app_scope: apps.map(({ appId }) => String(appId)),
      },
      sources: [
        {
          method: MCP_PACKAGE,
          status,
          tools: [...requiredTools],
          limitations: [
            "No record payloads collected.",
            "Inventory covers only Apps visible to the authenticated principal; tenant-wide completeness is not established.",
            "Permissions, views, JavaScript/CSS, Webhooks, and plugin configuration are not covered.",
            "Users, organizations, and groups are reserved in the snapshot but not collected in version 0.0.17.",
          ],
        },
      ],
      assets: { apps },
      configurations,
      deployment,
      identity_coverage: {
        status: "not-collected",
        users: null,
        organizations: null,
        groups: null,
        limitations: [
          "User lifecycle, organization hierarchy, group purpose, membership, and administrator concentration are not collected in version 0.0.17.",
        ],
      },
      unknowns,
    };
    await mkdir(outputDir, { recursive: true });
    const snapshotPath = path.join(outputDir, "snapshot.json");
    const runPath = path.join(outputDir, "run.json");
    await writeFile(snapshotPath, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
    await writeFile(
      runPath,
      `${JSON.stringify(
        {
          version: "0.0.17",
          runId,
          environmentId: environment.id,
          status,
          appCount: apps.length,
          completedAppCount: completed,
          unknownCount: unknowns.length,
          inventoryComplete: state.inventoryComplete,
          deploymentComplete: state.deploymentComplete,
          interruption: interrupted?.code ?? null,
          snapshotPath,
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    console.log(`Snapshot: ${snapshotPath}`);
    console.log(`Result: ${status}; App(s): ${apps.length}; unknown(s): ${unknowns.length}`);
    if (interrupted) process.exitCode = 1;
  } finally {
    mcp.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(`Read-only collection failed: ${error.message}`);
  process.exit(1);
}
