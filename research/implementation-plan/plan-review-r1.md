# Независимый review полного плана AI IDE

Candidate; read-only, 06.12.2026. Проверена пригодность плана к реализации, не готовность реализации. P0 не выявлены.

## P1 PR01: Explicit account binding пока не исключает скрытый Account Pooler route

`research/implementation-plan/architecture-proposal.md:129`

План связывает реальный аккаунт с canonical home и exact session tuple, но не определяет взаимодействие с уже существующим Account Pooler. При включённом пуле contributeEnv перенаправляет Codex на hub независимо от выбранного CODEX_HOME; hub может выбрать следующий подходящий аккаунт. Поэтому все home/session guards могут пройти, а inference выполнится под другим аккаунтом; model/usage/reset также могут описывать не тот источник. F19 уже требует не менять pooled routing неявно, но M2a/M2b этого gate не имеют.

Evidence:
- `bb-ide-design/plugins/account-pool/src/server.ts:321` — contributeFor учитывает thread bypass и canServe, а не exact execution account binding.
- `bb-ide-design/plugins/account-pool/src/server.ts:410` — Codex получает CODEX_OPENAI_BASE_URL и CODEX_POOL_AUTH_TOKEN для hub.
- `bb-ide-design/plugins/account-pool/src/hub.ts:917` — Выбор eligible/pinnable/candidates, затем bound/inherited/active/next допускает смену аккаунта.

Исправление: До M2a закрепить route mode в AccountBinding/execution snapshot: direct home, explicit pinned pool account или отдельный явно выбранный legacy pooled route. Для direct binding contribution пула должна быть обойдена через общий серверный policy path; для pinned pool выбирать только указанный account, без ротации/fallback. Внести этот контекст в model catalog/usage/reset и resume/retry. Gate: pool enabled/disabled, parent proxy, exhausted/disabled selected account, stale env и restart не меняют route/account и не расходуют другой аккаунт.

## P1 PR02: Auto-reset допускает расход до нулевой квоты и повторный consume одного exhaustion

`research/implementation-plan/architecture-proposal.md:143`

В архитектуре появляется произвольный threshold и max consumes/window/cooldown, но отсутствует обязательное remainingQuota=0 и уникальность exhaustion epoch. Это расходится с F41: fresh credit>0 и fresh authoritative remainingQuota ровно 0. Сериализация account/window и идемпотентность одной ResetOperation не предотвращают последовательное создание новых операций с новыми UUID после повторных quota0 events; cooldown/max ограничивают частоту, но не связывают decision с уже обработанным exhaustion.

Evidence:
- `research/implementation-plan/feature-inventory.md:60` — F41 прямо требует remainingQuota=0, отсутствие повторных списаний в одном exhaustion epoch, отмену ещё не начатых операций при disable/Stop/new binding.
- `research/implementation-plan/architecture-proposal.md:53` — ResetOperation не содержит exhaustion/decision identity.
- `research/implementation-plan/architecture-proposal.md:141` — Сериализация per account/window защищает одновременные операции, но не последовательные новые logical operations.

Исправление: Синхронизировать MD/JSON с F41: eligibility только fresh authoritative remainingQuota=0, fresh known credit>0 и актуальный opt-in revision. Ввести durable exhaustion/decision identity с unique/CAS claim; новую UUID разрешать только для нового доказанного exhaustion либо отдельного явного manual action. До actual consume повторно проверить enabled policy/binding generation; уже начатую операцию reconcile. Добавить тест repeated quota0 после success/noCredit/timeout/restart и после cooldown: второй grant не расходуется.

## P1 PR03: Часть функционального scope не доведена до реализации и gates

`research/implementation-plan/architecture-proposal.md:181`

M5 перечисляет рабочие панели и формы, но ни этот этап, ни другие milestones не назначают реализацию F15 IDE helper, F22 Advisor, F30 Memory и F36 global search. Для F15 не выбран context/actions/budget contract; для F30 не решена team-memory scope semantics; F36 требует объединения typed sources/paging. Инвентаризация уже установила эти пробелы, поэтому generic «полный интерфейс/action inventory» оставляет новые application contracts без этапа и проверяемого результата. Единственное архитектурное упоминание team.memory запрещает копировать её в rules, но не реализует функцию памяти.

Evidence:
- `research/implementation-plan/feature-inventory.md:34` — F15 prototype-only: отдельный контракт helper ещё нужен.
- `research/implementation-plan/feature-inventory.md:41` — F22: существующий Advisor должен быть подключён с сохранением opt-in/lifecycle.
- `research/implementation-plan/feature-inventory.md:49` — F30: выбрать team scope/link/project filter на существующем Memory store.
- `research/implementation-plan/feature-inventory.md:55` — F36: typed global search, bounded paging, project scope и stale response protection.

Исправление: До готовности полного плана добавить Feature ID→milestone→общий service/API→gap decision→acceptance gate для всех 41 features, с явными работами по этим четырём. Можно расширить M5: helper отдельный context/proposal/apply contract; memory — решение scope и existing store API; Advisor — reuse текущего opt-in reviewer path; search — existing index/registry aggregation. Все новые actions включить в SDK/CLI table, scope/revision/errors проверить по уже указанным acceptance cases. Не требуется второй helper/reviewer/memory runtime.

## P2 PR04: M7 не проверяет реально собранный и обновлённый desktop artifact

`research/implementation-plan/architecture-proposal.md:195`

Release gate заканчивается source/fake integration, migration rehearsal и cohort flags. Не определены clean packaged startup, upgrade установленного профиля и сопоставление source SHA/server/daemon/plugin/profile versions в фактических DMG/DEB. В этом репозитории уже был подтверждён случай нового frontend со старым backend и отсутствующими bundled plugins; новая account/team схема и MW особенно зависят от того, какой daemon/plugin реально установлен. Наличие общей TypeScript сборки и миграционного fixture это не покрывает.

Evidence:
- `bb-ide-design/docs/plans/ai-desktop-packaging-verification.md:9` — Ранее development IDE использовала frozen old backend с newer frontend; clean package не содержал тот же функционал.
- `bb-ide-design/AGENTS.md:9` — Если меняются общие инструкции, обязательны синхронизация personal profile и версия/domain constant/inventory snapshot.
- `bb-ide-design/docs/debugging-and-qa.md:7` — desktop:worktree даёт изолированное packaged startup с отказом при занятых портах, чтобы старый процесс не отвечал за новый build.

Исправление: Добавить в M7 stage-build gate без публикации: проверить фактический DMG/DEB на fresh owned data и populated old-profile upgrade, plugin registry/assets и полный актуальный personal profile, server-daemon handshake/protocol, fake-provider chat/team/WEB surfaces и source/build provenance. Проверить restart/rollback с сохранённой ledger. Отдельно указать неподтверждённые платформы и live auth; не требовать реальных credentials/inference ради packaging smoke.

## Не проверено

- Prototype runtime, changed by another owner, not inspected/tested for acceptance
- Live authentication, provider API/inference, account identities and entitlements, quota/reset consumption
- Installed host/native bridge versions, production/private settings and credentials
- Tests, builds, installs, commits, migrations and packaged applications were not run
- No external documentation was re-verified; reset claims used supplied local research as context

Файлы candidate только в /tmp; root должен просканировать их до переноса в workspace. Production/code/auth/settings не менялись.

