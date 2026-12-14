import { performance } from 'node:perf_hooks';
import { appendFileSync, readFileSync } from 'node:fs';
import { fakeInventoryPlatform } from './inventory-deployment-fake.mjs';
let elapsed = 0;
Date.now = () => Date.parse(process.env.TEST_NOW ?? '2026-11-11T00:00:00Z') + elapsed;
Object.defineProperty(performance, 'now', { value: () => elapsed });
const originalTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, ms, ...args) => {
  if ([1000, 5000].includes(ms)) { elapsed += ms; queueMicrotask(() => callback(...args)); return 0; }
  return originalTimeout(callback, ms, ...args);
};
const platform = fakeInventoryPlatform({ now: () => elapsed, runDirectory: process.env.TEST_RUN, scenario: process.env.TEST_SCENARIO });
if (process.env.TEST_STATE) for (const [id, app] of JSON.parse(readFileSync(process.env.TEST_STATE))) platform.apps.set(id, app);
globalThis.fetch = async (url, options) => {
  appendFileSync(process.env.TEST_CALLS, JSON.stringify({ method: options.method, path: url.pathname }) + '\n');
  return platform.fetch(url, options);
};
