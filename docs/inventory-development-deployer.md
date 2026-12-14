# Inventory development configuration deployer

The repository command creates six new Apps from the accepted inventory blueprint and operation contract, deploys their native fields and layout, and compares the resulting configuration. It does not implement the fifteen business operations or accept their business scenarios. It never creates records, changes permissions, deletes Apps, or creates a Space. The installed plugin and MCP runtime remain read-only.

Use this command only for the authorized development experiment after reviewing its preview. The environment's persisted `accessMode` is the permission boundary. The historical `customer-source` kind and `analysis-only` workflow do not prevent execution when `accessMode` is `read-write`.

## Prepare local inputs

Keep the blueprint, operation contract, real change plan, and capacity observation inside the active workspace. The selected environment must be the active ID in `.kintone-env-steward/environments.yaml`. Its canonical HTTPS origin must equal the command's explicit origin and all source bindings. Password authentication requires the configured username and password environment aliases to be injected into the process. The command calls the existing credential resolver and never loads a local password file. A Key Vault launcher can supply those aliases without writing them to disk.

Bind an existing ordinary Space and its default thread in the plan. Preserve all existing resources. The plan must describe exactly the six new Apps, their four configuration phases, and their dependency order. Synthetic plans are validation fixtures and cannot execute. If the plan references a baseline, its source must be a workspace-local file with matching SHA-256. Partial baseline coverage is acceptable and does not establish license usage.

Create a small capacity observation JSON from the environment's administration page, including undeployed Apps in the count:

```json
{
  "schema_version": "0.1",
  "kind": "inventory-license-capacity",
  "origin": "https://example.cybozu.com",
  "captured_at": "2026-11-11T00:00:00Z",
  "app_limit": 1000,
  "app_count": 10,
  "coverage": "complete-including-undeployed",
  "source_url": "https://example.cybozu.com/k/admin/system/"
}
```

These are illustrative values. Use a fresh observed time, limit, total count, and actual administration URL. The runner does not fetch `source_url`. The observation and preview each expire after 900 seconds. A future observation is refused. Before every create, the runner rechecks the original observation's age; it does not re-read the current license count. Other activity can consume capacity after the observation.

The plan's capacity must have `status: provided`, `provenance: real`, `scope: environment`, and `coverage: complete`. Its origin, capture time, limit, and count must match the observation. If the file is `capacity.json`, use `capacity.json#/app_limit` and `capacity.json#/app_count` as the quota and usage `source_ref` values. The runner reserves all six additions when checking capacity.

## Preview and execute

```sh
npm run deploy:inventory:development -- preview \
  --workspace /absolute/workspace --environment customer-source \
  --origin https://example.cybozu.com \
  --blueprint blueprint.json --operations operations.json \
  --plan plan.json --capacity-evidence capacity.json \
  --output outputs/kintone-env-steward/inventory-run
```

Preview performs one Space read and no writes. It can run with persisted read-only access and reports `executionReady: false` in that case. The output directory must be new and inside `outputs/kintone-env-steward/`. Review `preview.json` and `configuration.json`. Each final App name includes a unique run label and stays within 64 Unicode code points. The preview binds the source bytes, compiler implementation and native profile, generated configuration, selected credential references, Space identity, exact action order, limits, and recovery policy. App IDs remain symbolic until a create response supplies them.

Use the printed SHA-256 for execution:

```sh
npm run deploy:inventory:development -- execute \
  --workspace /absolute/workspace --environment customer-source \
  --origin https://example.cybozu.com \
  --blueprint blueprint.json --operations operations.json \
  --plan plan.json --capacity-evidence capacity.json \
  --run outputs/kintone-env-steward/inventory-run \
  --expected-preview-sha256 <reviewed-digest>
```

Execution recompiles from source and rechecks the exact preview. Editing generated request data cannot change execution. The permitted read-only to read-write transition does not invalidate the preview; changing the selected origin, environment, credential references, source bytes, or stable Space projection does. The runner validates persisted permission and target binding again immediately before each write.

All reads and writes share a serial queue with at least one second between request starts. Six Apps require at least 56 execution requests: 24 writes and 32 reads. Preview adds one read. Each extra deployment poll adds one request. At most 60 polls per App bounds execution at 410 requests. These are schedule counts, verified by the fake platform, rather than measured live timings. Polls after the first wait five seconds. Each response is limited to 2 MiB and each request to 30 seconds. Redirects are rejected.

## Results and failure recovery

`manifest.json` contains returned App IDs, their logical roles, and progress. `journal.jsonl` is authoritative. The runner fsyncs a write intent before sending a request and fsyncs the validated result before dependent requests. Initial and deployed form readbacks are retained in `initial-<id>.json` and `native-<id>.json`, with observation hashes in the journal, including when comparison fails. They contain configuration from the new Apps, not records, credentials, headers, or Space HTML.

A successful result says `configuration-verified` and `business_execution: NOT IMPLEMENTED`. `verification.json` preserves the compiler's operation-required constraints. A deployment response alone is insufficient: each App must reach `SUCCESS`, pass fields and layout comparison, and appear in the final Space readback in the bound thread.

Native comparison preserves localized system field codes discovered on each new App. It compares exact declared field membership, constraints, table children, option order, and layout order. Documented numeric-string forms are normalized. Only explicitly classified neutral defaults and presentation properties may be ignored; unexpected formulas, lookups, defaults, custom fields, or unknown properties stop verification. The deployed fields and layout must report the same revision. The command binds each mutation to the latest returned pre-live revision, but does not assume that the deployment preserves that revision number because the API does not document that equality.

HTTP errors retain only a bounded diagnostic: HTTP status, a validated `CB_` or `GAIA_` code, and canonical field paths that match the outgoing request. Messages, error IDs, headers, values, unknown paths, and option labels are discarded. Malformed, oversized, or unreadable error bodies produce a fixed body status instead of raw contents. Error bodies share the 2 MiB and 30-second limits. These diagnostics do not by themselves prove the root cause.

New journal events and outcomes use schema version 0.2, with an optional closed `http_error` object on stopped results. Existing version 0.1 journal records remain readable. The nested HTTP diagnostic has its own version 0.1. Existing run artifacts and locks are never migrated or rewritten by this update.

The command stops on every transport, HTTP, revision, validation, or durability failure. It does not retry writes, roll back configuration, adopt name matches, or delete partial resources. An ambiguous write reports `outcomeUnknown: true`. A lost create response may require manual inspection in App administration because the Space API excludes undeployed Apps.

The persistent scope record under `.kintone-env-steward/inventory-deployments/` binds the origin, Space, and system identity. It remains after success or failure. Every subsequent invocation for that scope refuses to create another copy, even with a new run folder. Stale records are not cleared based on process IDs. There is no `--resume`, `--force`, existing-App target, or generic request option. Preserve the scope record, journal, run label, timestamps, names, and returned IDs for separately reviewed reconciliation. Removing state is outside this command's recovery model.

Exit codes are 0 for completed preview or verified configuration, 1 for refusal or a stopped run, and 2 for usage or local I/O failures before execution starts. Run artifacts are small and stay on the active local filesystem; no bulk external storage is needed.

## Verification and API references

Run `node --test tests/inventory-deployment.test.mjs` for the stateful fake platform and real CLI child-process tests, then `npm test` for repository integration. The fake checks every mutation's durable intent, returned identities, revisions, endpoint methods, native defaults, failure boundaries, shared rate limit, and restart refusal. No production credentials or remote calls are used by these tests.

The native contract follows [Add Preview App](https://kintone.dev/en/docs/kintone/rest-api/apps/add-app/), [Get Space](https://kintone.dev/en/docs/kintone/rest-api/spaces/get-space/), [Get Form Fields](https://kintone.dev/en/docs/kintone/rest-api/apps/form/get-form-fields/), [Update Form Layout](https://kintone.dev/en/docs/kintone/rest-api/apps/form/update-form-layout/), [Deploy App Settings](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/deploy-app-settings/), and [Get App Deploy Status](https://kintone.dev/en/docs/kintone/rest-api/apps/settings/get-app-deploy-status/). Live configuration verification remains a separate recorded development run after independent review of this command.

## Recover the supported stopped prefix

`recovery-preview` and `recovery-execute` handle one stopped state. The product App must have a complete verified create, fields, layout, and deploy sequence. The purchase-order App must have a durable create result and initial observation, followed by a field-write intent and an unknown HTTP 400 stop. No later action may exist. The runner derives both App IDs from that journal. It rejects all other histories.

Keep the original run folder, plan, capacity observation, and scope lock intact. Supply unchanged blueprint and operation bytes. Prepare a new plan whose only changes are the capacity capture time, quota, usage, and their source references. Supply fresh complete capacity even though only four Apps remain to create. The capacity gate still reserves six slots.

From the authenticated App administration page, record the purchase-order App's exact ID, name, Space, and draft status in a workspace file. Use `status: "draft"` for the observed `未启用` state. This document is browser evidence with its own provenance. Preview settings and deploy status do not prove that an App is a draft. The runner does not infer draft status from an HTTP error.

```json
{
  "schema_version": "0.1",
  "kind": "inventory-draft-browser-evidence",
  "origin": "https://example.cybozu.com",
  "captured_at": "2026-11-12T00:00:00Z",
  "source_url": "https://example.cybozu.com/k/admin/app/index",
  "source_kind": "browser-observation",
  "app_id": "402",
  "name": "[0123456789ab] Purchase orders",
  "space_id": "11",
  "status": "draft"
}
```

Replace the example values with the current observation. The capture expires after 900 seconds. The exact administration URL above has no query string or trailing slash.

```sh
npm run deploy:inventory:development -- recovery-preview \
  --workspace /absolute/workspace --environment customer-source \
  --origin https://example.cybozu.com \
  --blueprint blueprint.json --operations operations.json \
  --plan fresh-plan.json --capacity-evidence fresh-capacity.json \
  --original-run outputs/kintone-env-steward/original-run \
  --original-plan original-plan.json \
  --original-capacity-evidence capacity.json \
  --draft-evidence draft.json \
  --output outputs/kintone-env-steward/recovery-run
```

Review the recovery `preview.json`, `source-upgrade.json`, `configuration.json`, and `recovery-observations.json`. The preview binds the original evidence, the two reused identities, the current implementation, browser evidence, and nineteen remaining actions. The upgrade check accepts only native profile 0.1 to 0.2, with exact outward integer NUMBER bounds and deferred business range enforcement. All unrelated configuration and the complete product definition must remain identical.

```sh
npm run deploy:inventory:development -- recovery-execute \
  --workspace /absolute/workspace --environment customer-source \
  --origin https://example.cybozu.com \
  --blueprint blueprint.json --operations operations.json \
  --plan fresh-plan.json --capacity-evidence fresh-capacity.json \
  --run outputs/kintone-env-steward/recovery-run \
  --expected-preview-sha256 <reviewed-recovery-digest>
```

Execution derives original source paths and the draft evidence path from the preview. It validates the original journal semantically, including request and response digests, evidence, manifest agreement, and scope-lock linkage. It checks product live configuration and published metadata, plus purchase preview settings, fields, and layout. These checks run before and after an exclusive recovery claim. The claim is an adjacent `.json.recovery` file derived from the original scope key. It is fsynced and never removed automatically, including after a crash before the first write. Another preview cannot bypass it.

Recovery shares the original transport and action executor. It performs nineteen writes, including four creates, with no product writes. Unknown writes and unsupported stopped histories remain terminal. The separately bound continuation below accepts only the known published-purchase comparison stop. Recovery preview needs seven reads. Execution needs at least 75 requests and at most 370 requests with the configured polling bound. These counts include checks before and after the claim, five deployment verifications, and a final read of all six Apps. They describe the request schedule, not live elapsed time.

The final pass checks all six configurations and published names, Space IDs, and thread IDs, then confirms Space membership. `final-<id>.json` stores those observations. `verification.json` hashes all six files. The original run and its unknown HTTP outcome remain unchanged. Recovery can report only configuration verification. Business operations, exact decimal range enforcement, and permissions remain unimplemented.

Run `node --test tests/inventory-recovery.test.mjs` for recovery-specific evidence, concurrency, failure, and replay checks. Run `npm test` for the complete suite. Neither command needs tenant access.

## Continue after the known published purchase comparison stop

`continuation-preview` and `continuation-execute` accept one stopped recovery history. Its nine journal events must prove three completed purchase writes, a deployed native observation, and a known comparison stop with `outcome_unknown: false`. The stop must identify the first DATE or DATETIME field whose additional `unique: false` property triggered the old comparator. The updated comparator accepts only that neutral value. It rejects `unique: true`, malformed values, and other unknown properties.

Keep both earlier runs, their source files, and their permanent claims intact. Supply the same blueprint and operations. The compiled configuration must equal the predecessor configuration. Prepare a fresh capacity observation and a plan with only the permitted capacity refresh. The two published App IDs come from the durable history. No current draft evidence is required. The predecessor's draft evidence is checked for freshness at its own preview time.

```sh
npm run deploy:inventory:development -- continuation-preview \
  --workspace /absolute/workspace --environment customer-source \
  --origin https://example.cybozu.com \
  --blueprint blueprint.json --operations operations.json \
  --plan continuation-plan.json --capacity-evidence continuation-capacity.json \
  --predecessor-run outputs/kintone-env-steward/recovery-run \
  --predecessor-plan fresh-plan.json \
  --predecessor-capacity-evidence fresh-capacity.json \
  --output outputs/kintone-env-steward/continuation-run
```

Review `preview.json`, `configuration.json`, and `continuation-observations.json`. The preview binds the original proof through the predecessor, all predecessor artifact hashes, two reused bindings, the current implementation, and sixteen remaining actions. Historical reconstruction retains the predecessor's recorded implementation digest. A changed source, claim, request, result, native observation, or manifest fails validation. An extra intent or an unknown outcome is unsupported.

Preview reads current published metadata, fields, and layout for both reused Apps, plus Space membership. The names, revisions, native definitions, Space, and thread must match the accepted evidence. Execution repeats those checks before and after its exclusive claim. Both reused Apps receive no writes.

```sh
npm run deploy:inventory:development -- continuation-execute \
  --workspace /absolute/workspace --environment customer-source \
  --origin https://example.cybozu.com \
  --blueprint blueprint.json --operations operations.json \
  --plan continuation-plan.json --capacity-evidence continuation-capacity.json \
  --run outputs/kintone-env-steward/continuation-run \
  --expected-preview-sha256 <reviewed-continuation-digest>
```

Execution derives predecessor paths from the reviewed preview. Its permanent `.json.recovery.continuation` claim links the predecessor directory, preview hash, and recovery-claim hash to the new run. A stop after the claim consumes the continuation, including an interruption before the first write. Neither a second run folder nor another continuation can bypass that claim.

Continuation uses the shared writer for sixteen writes and four creates. Preview requires seven reads. The tested execution schedule requires 69 requests with one successful poll per new App, or at most 305 requests with the configured poll bound. The final read verifies all six published configurations, metadata, and Space membership. Earlier journals and outcomes retain their historical meaning. A stopped continuation has no supported automatic successor.

Run `node --test tests/inventory-continuation.test.mjs` for the two-stage synthetic chain, actual CLI commands, exact history checks, published drift, races, and interruption boundaries. Run `npm test` for repository integration.
