# Skill portfolio audit

Headless, stateless, read-only plugin using existing CLI, RPC and SDK APIs.
No filesystem crawler, skill execution, database, watcher, agent configuration hook,
external MCP or model calls. All candidate conclusions remain advisory.

See [command reference](skills/skill-portfolio-cli/SKILL.md) and
[profile audit contract](../../distribution/personal-profile/skills/skill-portfolio-auditor/references/audit-contract.md).

CLI and RPC invoke the same `auditCatalog` function over `bb.sdk.skills.list`.
Input boundaries reject unknown request fields, invalid budgets, oversized inventories,
malformed metadata and duplicate catalog ids. RPC and CLI failures produce errors, not
empty passing reports. The pure analyzer has no file or process APIs.

Development checks (from repository root, prepared environment):

```sh
pnpm exec turbo run test typecheck lint --filter=bb-plugin-bb--skill-portfolio-audit --env-mode=loose --cache-dir=.turbo/cache
pnpm exec turbo run test:catalog --filter=bb-plugin-bb--skill-portfolio-audit --env-mode=loose --cache-dir=.turbo/cache
```

The catalog integration test uses the real server resolver with a temporary data directory
and staged profile roots. It does not install anything into the live profile. Bundled registrations use the reserved bb--skill-portfolio-audit ID. The server
profile integration test also exercises the installed plugin through SDK and CLI.

Tests intentionally import the real catalog resolver in `catalog.integration.test.ts`
only; the runtime uses public Plugin SDK APIs exclusively. See [integration handoff](INTEGRATION.md).
