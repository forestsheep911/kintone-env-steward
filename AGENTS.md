# Development Notes

This repository develops the Codex plugin at
`plugins/kintone-env-steward/`.

## Product Direction

Treat the product as an assistant for understanding, building, and evolving
kintone environments. Governance is a major workflow on shared environment
capabilities. Its primary subject is configuration and schema: apps, fields,
layouts, process management,
permissions, spaces, customizations, integrations, ownership, and lifecycle.
Record-level business analysis is an optional signal, not the core product.
Scoped data import, migration, and correctness checks needed for implementation
belong to the long-term scope, but require their own supported operations.
Capability maturity (understand, build, evolve) is separate from operation
authorization and task risk. Current v0.0.17 remains read-only at runtime.

Use this sequence:

1. discover the environment without mutation;
2. normalize evidence into a versioned snapshot;
3. explain observed state, dependencies, and unknowns; evaluate governance rules
   when the task calls for them;
4. define the desired blueprint and business acceptance criteria for build or
   evolution tasks;
5. prepare a reviewable change plan with impact and recovery boundaries;
6. change an environment only after explicit authorization and a fresh preview;
7. verify and record the result.

Use the shared resource model for observed snapshots, desired blueprints, change
plans, and execution evidence, while keeping their meanings distinct. Follow
`docs/roadmap.md` for capability gates. Prove a small isolated build and its
subsequent evolution before expanding write coverage; complete governance
coverage is not a prerequisite for an isolated build.

## Safety

- Default to read-only operation.
- Never infer permission to mutate from permission to inspect.
- Do not commit credentials, cookies, exported customer data, or run outputs.
- Identify the kintone domain and existing target app IDs before any operation.
  For a supported creation operation, bind the exact creation scope first and
  record returned IDs before dependent operations.
- Separate observed facts, inferred risks, and recommendations.
- Treat browser-observed settings as evidence with provenance, not as an API
  contract.
- Require a recovery path for every supported mutation.

## Repository Conventions

- Keep user-facing project documentation under `docs/`.
- Keep runtime instructions required by Codex inside the plugin skill.
- Write generated artifacts under the user's active workspace, normally
  `outputs/kintone-env-steward/<timestamp>/`, never inside the plugin.
- Define versioned JSON schemas before adding deterministic collectors or
  policy evaluators.
- Add scripts only when they can be tested without a production environment.

