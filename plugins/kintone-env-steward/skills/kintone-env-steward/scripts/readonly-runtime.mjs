import { performance } from "node:perf_hooks";

const AUTH_FIELDS = {
  "api-token": [["apiToken", "KINTONE_API_TOKEN"]],
  password: [["username", "KINTONE_USERNAME"], ["password", "KINTONE_PASSWORD"]],
  "client-certificate-password": [
    ["username", "KINTONE_USERNAME"], ["password", "KINTONE_PASSWORD"],
    ["pfxFilePath", "KINTONE_PFX_FILE_PATH"], ["pfxPassword", "KINTONE_PFX_FILE_PASSWORD"],
  ],
};
const REFERENCE_KEYS = ["usernameEnv", "passwordEnv", "apiTokenEnv", "pfxFilePathEnv", "pfxPasswordEnv"];

function targetUrl(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error("Invalid configured or inherited kintone base URL"); }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("kintone base URL must be an HTTPS origin without credentials, path, query, or fragment");
  }
  return url.origin;
}

export function resolveMcpEnvironment(environments, selectedId, inherited, legacy) {
  const selected = environments?.filter(({ id }) => id === selectedId) ?? [];
  if (selected.length !== 1) throw new Error("Select exactly one configured environment ID");
  const environment = selected[0];
  const method = environment.credentialRef?.method;
  if (!Object.hasOwn(AUTH_FIELDS, method)) throw new Error("Unsupported credential method");
  const fields = AUTH_FIELDS[method];
  const baseUrl = targetUrl(environment.baseUrl);
  if (inherited.KINTONE_BASE_URL !== undefined && targetUrl(inherited.KINTONE_BASE_URL) !== baseUrl) {
    throw new Error("Inherited kintone base URL does not match the selected environment");
  }
  const aliases = new Set();
  for (const entry of environments) {
    const names = REFERENCE_KEYS.map((key) => entry.credentialRef?.[key]).filter((value) => value !== undefined);
    if (names.some((name) => typeof name !== "string" || !/^[A-Z][A-Z0-9_]+$/.test(name)) || new Set(names).size !== names.length) {
      throw new Error("Credential references must be distinct valid environment variable names");
    }
    for (const name of names) aliases.add(name);
  }
  const refs = environment.credentialRef;
  if (fields.some(([field]) => typeof refs[`${field}Env`] !== "string")) {
    throw new Error("Required credential references are missing");
  }
  const injected = REFERENCE_KEYS.some((key) => refs[key] !== undefined && Object.hasOwn(inherited, refs[key]));
  if (!injected && legacy === undefined) return { kind: "legacy-required" };
  const values = fields.map(([field]) => injected ? inherited[refs[`${field}Env`]] : legacy[field]);
  if (values.some((value) => typeof value !== "string" || value.trim().length === 0)) {
    throw new Error(injected ? "Injected credentials are incomplete or empty" : "Local credentials are incomplete or empty");
  }
  const env = Object.fromEntries(Object.entries(inherited).filter(([key, value]) =>
    value !== undefined && !key.startsWith("KINTONE_") && !aliases.has(key)));
  env.KINTONE_BASE_URL = baseUrl;
  fields.forEach(([, canonical], index) => { env[canonical] = values[index]; });
  return { kind: "ready", env };
}

export function createSerialToolQueue({ intervalMs = 1000, clock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} } = {}) {
  if (!Number.isFinite(intervalMs) || intervalMs < 0) throw new Error("Invalid tool interval");
  let tail = Promise.resolve();
  let lastStart = -Infinity;
  let terminal;
  return (task) => {
    const result = tail.then(async () => {
      if (terminal) throw terminal;
      while (clock.now() - lastStart < intervalMs) {
        await clock.sleep(intervalMs - (clock.now() - lastStart));
      }
      if (terminal) throw terminal;
      lastStart = clock.now();
      try { return await task(); } catch (error) {
        if (["rate-limited", "timeout", "transport-failed"].includes(error.code)) terminal = error;
        throw error;
      }
    });
    tail = result.catch(() => {});
    return result;
  };
}
