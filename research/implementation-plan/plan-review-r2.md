# Follow-up review: PR01–PR04

Candidate, 06.12.2026. Узкий review архитектуры revision 3 и delivery-plan.json.

Открытых существенных замечаний в повторно проверенном scope нет. Четыре замечания закрыты на уровне плана, не реализации.

- **PR01 resolved_in_plan** — Route modes nativeDirect/poolPinned/autoPool are explicit. Scoped pool bypass, implemented-only pin/no fallback, effective endpoint/account checks after env contributions, inherited proxy, model/usage/reset/inference identity and M2a conformance are required; JSON accountRouting and M2a gate agree. Evidence: `research/implementation-plan/architecture-proposal.md:131`, `research/implementation-plan/architecture-proposal.md:169`
- **PR02 resolved_in_plan** — Only authoritative remainingQuota===0 triggers auto consume. Durable epoch only advances on observed recovery/new official window; manual/auto share unique decision/provider key; unknown retains fence; binding/policy CAS is checked immediately before effect. Architecture JSON autoReset/M6 and delivery F41 preserve these rules. Evidence: `research/implementation-plan/architecture-proposal.md:145`, `research/implementation-plan/architecture-proposal.md:147`
- **PR03 resolved_in_plan** — F15/F22/F30/F36 have explicit M5 work packages and acceptance, using existing send/review/memory/search primitives. Delivery maps all 41 inventory features to valid milestones, service evidence, implementation work, gaps and acceptance. Stage dependencies and gates match architecture JSON. Evidence: `research/implementation-plan/architecture-proposal.md:187`, `research/implementation-plan/architecture-proposal.md:194`, `research/implementation-plan/delivery-plan.json:1`
- **PR04 resolved_in_plan** — M7 requires actual isolated DMG/DEB fresh startup and populated old-profile upgrade, full nonsecret profile/plugins/assets/protocol compatibility and SHA→build→runtime provenance, fake-provider smoke/restart/migration/ledger rollback checks. JSON M7 gate contains the same mandatory artifact verification. Evidence: `research/implementation-plan/architecture-proposal.md:210`

Проверки согласованности документов: 9/9 passed. 41 уникальная feature, 10 milestones, валидные двусторонние связи и DAG, равенство JSON gates/dependencies/work packages, сохранён обязательный manual WEB scope.

Готовность полного плана не объявляется: M0/freeze и финальная сверка действий макета ещё выполняются.

## Не проверено

- Prototype runtime and final prototype freeze/action inventory
- Production/runtime behavior or source changes beyond prior targeted evidence
- Live auth/inference/API/reset consumption, real account capabilities/identities/quotas
- Tests/builds/migrations/installers/upgrades were not executed; their gates are plan requirements
- No scans or workspace writes performed by this reviewer; root scan required before copying candidates

Root должен просканировать /tmp candidates до переноса в workspace.

