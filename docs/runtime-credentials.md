# Runtime credentials and request limits

The read-only collector uses the selected environment's `credentialRef` in
`.kintone-env-steward/environments.yaml`. `analyze-environment.mjs` passes its
process environment to the collector. A secret-manager launcher can inject the
configured variables without creating `credentials.local.json`.

## Credential selection

Only the selected environment's configured variable names supply injected
credentials. Generic inherited MCP credentials do not substitute for those
references. The required references depend on `credentialRef.method`:

| Method | Required references |
| --- | --- |
| `password` | `usernameEnv`, `passwordEnv` |
| `api-token` | `apiTokenEnv` |
| `client-certificate-password` | `usernameEnv`, `passwordEnv`, `pfxFilePathEnv`, `pfxPasswordEnv` |

If any configured reference for the selected environment is present, the
collector requires all credentials for that method. An empty value counts as
present and fails validation. Injected values never merge with saved values.
If none of the selected references is present, the collector reads the existing
version `1.0` local credential store and uses only its exact environment ID entry.
A complete injection never opens that file.

The selected environment ID must match exactly one configuration entry.
Credential reference names must be valid, distinct environment variable names
within each environment. Required references must exist before either injected
or local credentials can be selected. The configured URL must be an HTTPS origin without
userinfo, a path, a query, or a fragment. An inherited `KINTONE_BASE_URL` acts as
an assertion and must match the configured origin. Hostname case, default ports,
and an optional trailing slash normalize through URL parsing.

Before starting the pinned official `@kintone/mcp-server@1.9.0`, the collector
removes every inherited `KINTONE_*` variable and every credential reference
variable named in any configured environment. It then adds the selected URL
and only the canonical MCP variables needed by the chosen method. Other process
variables, including PATH, proxy, and TLS settings, remain available to the child.
Secret-provider access remains outside the plugin. No Azure dependency is required.

## Read requests and interrupted runs

The seven-tool read allowlist remains unchanged. The collector does not request
records or invoke mutation tools. All inventory, configuration, and deployment
tool calls share one serial queue, with at least 1000 milliseconds between request
starts and at most one request in flight. `--concurrency` controls app producers
and defaults to one. It cannot increase the MCP request budget.

A decoded rate-limit error stops the queue without retry. A timeout or a failed MCP connection also stops
the queue because the request may still be in flight. Waiting and future tool
calls fail without dispatch. Completed evidence remains in `snapshot.json` and
`run.json`, with partial status and explicit unknown coverage. An interrupted
inventory retains completed pages and marks pagination incomplete. The collector
exits nonzero, so `analyze-environment.mjs` stops before building a report site.
Ordinary per-source permission failures remain unknown evidence and allow later
reads to proceed.

The pinned REST client formats errors as `[status] [code] message`, and the MCP
SDK converts thrown errors to text tool errors. The collector recognizes the
explicit `[429]` form, the REST client's string-response `429: Too Many Requests`
form (including an empty status description), explicit HTTP or status 429 text,
and structured HTTP status 429.
It emits fixed safe messages and does not retain upstream stderr or
raw error payloads. Run metadata records the interruption code and inventory and
deployment completion flags without credential values.

The analyzer saves successfully collected resources and the partial snapshot in
the [local scan database](local-scan-storage.md). Optional App settings and
administration collection in the same run use the selected username and
password and are skipped after an MCP interruption.

Inventory describes Apps visible to the authenticated principal. A completed run
does not prove that the principal can see every App in the tenant.

## Offline verification

`npm test` runs the credential and queue tests and the existing capability tests.
The runtime tests use synthetic credentials and a fake local `npx` MCP process.
They exercise the actual collector and analysis CLIs without a network connection
or a local credential file, plus interrupted inventory, configuration, and
deployment collection and ordinary permission failures.
