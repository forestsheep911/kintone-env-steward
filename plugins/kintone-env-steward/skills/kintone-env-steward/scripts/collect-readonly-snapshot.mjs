#!/usr/bin/env node

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { parseYaml } from "./yaml-lite.mjs";
import { resolveMcpEnvironment, createSerialToolQueue } from "./readonly-runtime.mjs";
import { collectAdminUiDerived, ADMIN_RESOURCE_KEYS } from "./collect-admin-ui-derived.mjs";
import { collectAppSettingsAudit, ENDPOINTS } from "./collect-app-settings-audit.mjs";
import { persistedInventory, INVENTORY_KEY } from "./collect-inventory.mjs";
import { CollectionError, safeFailure, sourceStatus } from "./collection-runtime.mjs";
import { ScanStore, databasePath } from "./scan-store.mjs";
import { randomUUID } from "node:crypto";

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
const includeAdminUi = args.includes("--include-admin-ui");
const includeAppSettings = args.includes("--include-app-settings");
const concurrency = Number(option("--concurrency") ?? "1");
if (!environmentId || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) {
  console.error(
    "Usage: collect-readonly-snapshot.mjs --environment <id> [--workspace <dir>] [--output <dir>] [--concurrency 1-10] [--include-admin-ui] [--include-app-settings]",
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
  const coverage = code === "tool-failed" && /GAIA_IL23/.test(text) ? "unsupported" :
    code === "tool-failed" && (Number(status) === 401 || Number(status) === 403 ||
      /(?:403|401|CB_NO02|GAIA_NO01)/.test(text)) ? "forbidden" : "request-failed";
  return Object.assign(new CollectionError(coverage, messages[code]), { code });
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
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(safeMcpError(null, "timeout"));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      send({ jsonrpc: "2.0", id, method, params });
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
      const data = extractStructured(result);
      if (!data || typeof data !== "object" || data.text) {
        throw new CollectionError("parse-failed", "Unrecognized MCP response");
      }
      const expected = {
        "kintone-get-apps": "apps",
        "kintone-get-app-deploy-status": "apps",
        "kintone-get-form-layout": "layout",
      }[name];
      if ((expected && !Array.isArray(data[expected])) ||
          (name === "kintone-get-form-fields" && (!data.properties || typeof data.properties !== "object")) ||
          (name === "kintone-get-process-management" && typeof data.enable !== "boolean")) {
        throw new CollectionError("parse-failed", "Unrecognized MCP configuration shape");
      }
      return data;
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

async function collectDeployment(callTool, appIds, deployment, unknowns) {
  for (const apps of chunk(appIds, 300)) {
    try {
      const response = await callTool("kintone-get-app-deploy-status", { apps });
      deployment.apps.push(...response.apps);
    } catch (error) {
      if (isTerminal(error)) throw error;
      unknowns.push({
        source: "deployment",
        error: safeFailure(error),
      });
    }
  }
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

  const runId = option("--run-id") ?? `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`;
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

  const store = new ScanStore(databasePath(workspace));
  let run;
  try {
    run = store.start(runId, { environmentId: environment.id, baseUrl: environment.baseUrl,
      appScope: environment.appScope, includeAdminUi, includeAppSettings }, option("--resume-from"));
  } catch (error) { store.close(); throw error; }
  const authEnvironment = resolved.env;
  const mcp = startMcp(authEnvironment);
  let resourceRun = run;
  const callTool = (name, toolArguments) => store.capture(resourceRun,
    `mcp:${name}:${JSON.stringify(toolArguments)}`, () => mcp.callTool(name, toolArguments));
  try {
    store.plan(runId, [INVENTORY_KEY, "rest:phase", ...ADMIN_RESOURCE_KEYS.map((key) => `admin-ui:${key}`)]);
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

    const observedApps = [];
    let recovered;
    let interrupted;
    try {
      recovered = await persistedInventory(store, run, mcp.callTool, environment.appScope, observedApps);
    } catch (error) {
      if (!isTerminal(error)) throw error;
      interrupted = error;
    }
    if (recovered) resourceRun = recovered.effectiveRun;
    const apps = recovered?.inventory.apps ?? observedApps;
    const unknowns = recovered?.inventory.unknowns ?? [];
    if (interrupted) unknowns.push({ source: "app-inventory", code: interrupted.code, error: interrupted.message });
    const configurations = {};
    store.plan(runId, apps.flatMap(({ appId }) => [
      ...Object.values(CONFIG_TOOLS).map(([name, makeArguments]) => `mcp:${name}:${JSON.stringify(makeArguments(String(appId)))}`),
      ...Object.keys(ENDPOINTS).map((key) => `rest:${appId}:${key}`),
    ]));
    for (const ids of chunk(apps.map(({ appId }) => String(appId)), 300)) store.plan(runId, [`mcp:kintone-get-app-deploy-status:${JSON.stringify({ apps: ids })}`]);
    let completed = 0;

    for (const batch of chunk(apps, concurrency)) {
      if (interrupted) break;
      await Promise.all(
        batch.map(async ({ appId }) => {
          const config = configurations[String(appId)] = {};
          for (const [key, [name, makeArguments]] of Object.entries(CONFIG_TOOLS)) {
            if (interrupted) return;
            try {
              config[key] = await callTool(name, makeArguments(String(appId)));
            } catch (error) {
              if (isTerminal(error)) interrupted ??= error;
              unknowns.push({ appId: String(appId), source: key, code: error.code, error: safeFailure(error) });
              config[key] = null;
            }
          }
          if (!interrupted) console.log(`Schema: ${++completed}/${apps.length} App(s)`);
        }),
      );
    }

    const deployment = { apps: [] };
    let deploymentComplete = false;
    if (!interrupted) {
      try {
        await collectDeployment(callTool, apps.map(({ appId }) => String(appId)), deployment, unknowns);
        deploymentComplete = true;
      } catch (error) {
        if (!isTerminal(error)) throw error;
        interrupted = error;
        unknowns.push({ source: "deployment", code: error.code, error: error.message });
      }
    }
    if (interrupted) {
      for (const { appId } of apps) {
        const config = configurations[String(appId)] ??= {};
        for (const key of Object.keys(CONFIG_TOOLS)) {
          if (Object.hasOwn(config, key)) continue;
          config[key] = null;
          unknowns.push({ appId: String(appId), source: key, error: "Not collected after interruption; evidence is unknown" });
        }
      }
    }
    const mcpStatus = unknowns.length ? "partial" : "complete";
    const username = authEnvironment.KINTONE_USERNAME;
    const password = authEnvironment.KINTONE_PASSWORD;
    const baseUrl = authEnvironment.KINTONE_BASE_URL;
    let appSettingsAudit = null;
    if (includeAppSettings && !interrupted) {
      if (!username || !password) throw new Error("App-setting REST audit requires a username and password");
      const authorization = Buffer.from(`${username}:${password}`, "utf8").toString("base64");
      appSettingsAudit = await collectAppSettingsAudit({ baseUrl, authorization, appIds: apps.map(({ appId }) => String(appId)), concurrency: Math.min(concurrency, 4), capture: (key, collect) => store.capture(resourceRun, key, collect) });
      store.save(runId, "rest:phase", appSettingsAudit.unknowns.length ? "partial" : "complete", null);
      unknowns.push(...appSettingsAudit.unknowns);
      for (const [appId, audit] of Object.entries(appSettingsAudit.byApp)) configurations[appId].audit = audit;
    }
    let adminUiCoverage = null;
    if (includeAdminUi && !interrupted) {
      try {
        adminUiCoverage = await collectAdminUiDerived({ workspace, environmentId, outputDir, connection: { baseUrl, username, password },
          checkpoint: (key, status, data) => store.save(runId, `admin-ui:${key}`, status, data) });
        // Admin adapters retain summary evidence only; rerun this experimental phase on resume.
        store.save(runId, "admin-ui:summary", adminUiCoverage.status, adminUiCoverage);
        if (adminUiCoverage.status !== "complete") {
          unknowns.push({ source: "admin-ui-derived", error: "One or more UI-derived administration resources were unavailable" });
        }
      } catch (error) {
        store.save(runId, "admin-ui:summary", "failed", null);
        unknowns.push({ source: "admin-ui-derived", error: safeFailure(error) });
      }
    }
    const status = unknowns.length ? "partial" : "complete";
    const snapshot = {
      schema_version: "0.5",
      coverage: { version: 1, resources: store.resources(runId) },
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
          status: mcpStatus,
          tools: [...requiredTools],
          limitations: [
            "No record payloads collected.",
            "Permissions, views, JavaScript/CSS, Webhooks, and plugin configuration are not covered.",
            "Users, organizations, and groups are reserved in the snapshot but not collected in version 0.0.17.",
          ],
        },
        ...(appSettingsAudit ? [{ method: "kintone-public-rest-app-settings", status: appSettingsAudit.unknowns.length ? "partial" : "complete", tools: Object.keys(appSettingsAudit.byApp[Object.keys(appSettingsAudit.byApp)[0]] ?? {}), limitations: ["Webhook settings are not covered by the public App REST API catalog.", "Customization file bodies, notification recipients, permission principal identifiers, and administrator-note bodies are not persisted."] }] : []),
        ...(!appSettingsAudit ? [{ method: "kintone-public-rest-app-settings", status: "not-collected", tools: [], limitations: [interrupted && includeAppSettings ? "App settings audit was skipped after MCP interruption." : "App settings audit was not enabled."] }] : []),
        { method: "admin-ui-derived", status: sourceStatus(store.resources(runId), "admin-ui:"), tools: includeAdminUi ? ADMIN_RESOURCE_KEYS : [], limitations: ["Experimental UI-derived summaries; unsupported resources are explicit coverage gaps."] },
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
      admin_ui_coverage: adminUiCoverage,
      unknowns,
    };
    store.finish(runId, status, snapshot);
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
          inventoryComplete: Boolean(recovered),
          deploymentComplete,
          interruption: interrupted?.code ?? null,
          databasePath: databasePath(workspace),
          resumedFrom: run.resumeFrom ?? null,
          resources: store.resources(runId),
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
  } catch (error) {
    // Preserve a finalized snapshot when only file export failed.
    if (!store.list().find((item) => item.id === runId)?.finished_at) store.finish(runId, "failed");
    throw error;
  } finally {
    mcp.close();
    store.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(`Read-only collection failed: ${error.message}`);
  process.exit(1);
}
