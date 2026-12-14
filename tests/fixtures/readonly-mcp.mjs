#!/usr/bin/env node
import { createInterface } from "node:readline";
import { appendFileSync, writeFileSync } from "node:fs";
const names = ["kintone-get-app", "kintone-get-apps", "kintone-get-form-fields", "kintone-get-form-layout", "kintone-get-process-management", "kintone-get-app-deploy-status", "kintone-get-general-settings"];
const scenario = process.env.FAKE_SCENARIO;
const capturedKeys = ["KINTONE_BASE_URL", "KINTONE_USERNAME", "KINTONE_PASSWORD", "KINTONE_API_TOKEN", "DEV_PASS"];
writeFileSync(process.env.FAKE_ENV_PATH, JSON.stringify(Object.fromEntries(capturedKeys.filter((key) => Object.hasOwn(process.env, key)).map((key) => [key, process.env[key]]))));
const reply = (id, result) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method === "initialize") reply(message.id, { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "offline-fixture", version: "1" } });
  if (message.method === "tools/list") reply(message.id, { tools: [...names, "kintone-update-app", "kintone-get-records"].map((name) => ({ name })) });
  if (message.method !== "tools/call") continue;
  const { name, arguments: args } = message.params;
  appendFileSync(process.env.FAKE_CALL_PATH, `${JSON.stringify({ name, args, start: performance.now() })}\n`);
  if (scenario === "timeout" && name === "kintone-get-form-fields") continue;
  const inventoryHalt = scenario === "inventory429" && args.offset === 100;
  const configHalt = ["configuration429", "plain429", "blank429"].includes(scenario) && name === "kintone-get-form-layout";
  const deployHalt = scenario === "deployment429" && name === "kintone-get-app-deploy-status";
  if (inventoryHalt || configHalt || deployHalt) {
    if (["plain429", "blank429"].includes(scenario)) {
      reply(message.id, { isError: true, content: [{ type: "text", text: scenario === "blank429" ? "429: " : "429: Too Many Requests" }] });
      continue;
    }
    reply(message.id, { isError: true, ...(configHalt ? { structuredContent: { status: 429 } } : {}), content: [{ type: "text", text: `[429] [GAIA] ${process.env.KINTONE_PASSWORD} upstream diagnostic` }] });
    continue;
  }
  if (scenario === "permission" && name === "kintone-get-form-layout") {
    process.stderr.write(`${process.env.KINTONE_PASSWORD} upstream stderr\n`);
    reply(message.id, { isError: true, content: [{ type: "text", text: `[403] ${process.env.KINTONE_PASSWORD}` }] });
    continue;
  }
  let result = {};
  if (name === "kintone-get-apps") result = { apps: scenario === "empty" ? [] : scenario === "inventory429" ? Array.from({ length: 100 }, (_, i) => ({ appId: String(i + 1), name: `App ${i + 1}` })) : [{ appId: "1", name: "Synthetic App" }] };
  if (name === "kintone-get-form-fields") result = { properties: {} };
  if (name === "kintone-get-form-layout") result = { layout: [] };
  if (name === "kintone-get-process-management") result = { enable: false };
  if (name === "kintone-get-app-deploy-status") result = { apps: [{ app: "1", status: "SUCCESS" }] };
  if (name === "kintone-get-form-fields") result = { properties: {} };
  if (name === "kintone-get-form-layout") result = { layout: [] };
  if (name === "kintone-get-process-management") result = { enable: false };
  if (scenario === "transport-exit") setTimeout(() => process.exit(17), 10);
  reply(message.id, { content: [{ type: "text", text: JSON.stringify(result) }] });
}
