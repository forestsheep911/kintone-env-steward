# Local HTML report

Prefer the complete read-only pipeline:

```text
node scripts/analyze-environment.mjs \
  --workspace <active-workspace> \
  --environment <exact-environment-id>
```

To rebuild only the report site from an existing snapshot:

```text
node scripts/build-report-site.mjs \
  --snapshot <run-directory>/snapshot.json \
  --output <run-directory>/report-site
```

Start the loopback-only report server:

```text
node scripts/report-ui-server.mjs \
  --site <run-directory>/report-site \
  --port 4318
```

Use port 4318 by default. Keep the configuration console on port 4317. If 4318
is already occupied, inspect the exact listener before choosing a different
port. Never bind the report to a LAN address.

The generated directory contains:

- `index.html`: report entry page;
- `styles.css`: presentation;
- `app.js`: local filtering and App detail interactions;
- `report-data.json`: normalized, non-record governance evidence.

Do not copy credentials, record payloads, cookies, or tokens into the report.
Field names that suggest sensitive content may be listed as schema evidence,
but the corresponding record values must never be collected for this report.

When the public App settings audit is enabled, the App detail lists each
observed App Action, destination App ID, and the source and destination field
mapping. Field labels are displayed when present in the snapshot, with field
codes available on hover. The report indicates whether a condition is
configured. It omits the condition text and eligible user or group identifiers.
An older snapshot can provide an action count without mapping details.
Actions connecting two Apps in scope also contribute an explicit relationship
to the system candidates.

Treat automatic functional categories as inference. Preserve source scope,
collection time, evidence coverage, limitations, confidence, and App IDs.
