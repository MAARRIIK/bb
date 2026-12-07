# Полный план переноса нового макета AI IDE

Статус: макет tag15 проверен, M0 завершён. Полная карта41 функций, архитектура revision3, зависимости и критерии приёмки подготовлены и прошли независимую проверку документов. [Фиксация макета и доказательства](../../design/assets/verification/final14/source-manifest.json). Архитектурный gate M1 и минимальный account gate M2a проверены на существующем core. M3 bounded source gate завершён; M4 и M5 остаются in_progress с новыми ограниченными source slices ниже. OpenRouter/OpenCode отдельно интегрированы в исходники. По явному разрешению пользователя исходный снимок опубликован в публичную [ветку MAARRIIK/bb](https://github.com/MAARRIIK/bb/tree/feat/ide-design-and-agent-tooling); GitHub подтвердил первоначальный снимок95cc17fee514a39496e40719f5b5bfaf918d8022.

## Текущий проверенный source checkpoint — 07.12.2026

Проверенный последовательный сценарий M4 опубликован в `c004ea80`. Предшествующий `f9b5272`: parser `/goal` с agent-only контекстом проверен 871 тестом, типами/lint; исследование сбросов расширено до 26 маршрутов. Живой parser ещё не обновлён. Реальные сбросы и автосбросы агентами не используются.

В `c004ea80` опубликован ограниченный последовательный сценарий M4: тот же chief принимает raw D/F, атомарно проверяет результат и резервирует обработку ошибки либо explicit final; итог доставляется через существующий M3 один раз, с сохранением owner review. Полный DB 1186/1186, focused 56/56 (перекрываются), server connected 5/5, типы/lint и независимое ревью прошли. Координатор повторно проверил итоговые SERVER 5/5 после последних изменений: `team-implementation/m4-same-chief-coordinator-final.json`. Файлы совпали с frozen manifests. Это HTTP/SQLite/fake-RPC proof. Отдельный controlled-native same-conversation context refresh/request-identity срез проверен в `63f14d90` и исправлении `11c8349b`: широкие explicit checks — 437 passed, 1 Linux skip, 0 failed; orphan-WIP остаётся RED и исключён. Evidence: `team-implementation/m4-native-context-evidence/`. Коммит `8310258a` добавил internal graph-chat seam с durable compiler pin capture/replay/admit/start/running; 93 tests + 5 post-DATA-V6, глобальные DB types/lint прошли. Затем bounded rejected-stage rework проверен коммитами `38d39278`, `806f14f2`, `d5835635`: full source20k and original spec9k read in checks (not product limits), тот же chief. Success: D2→explicit final→M3 result once. Exhaustion: real Stop ACK before physical failed team queue, no root/origin result receipt; next ordinary origin request admitted once. Success dependencies unchanged. DB36 focused / full DB1230, SERVER connected12 includes legacy7 + G1 five; Guide76, types/lint/build passed; independent review `ad420478…` без findings по exact 6 source hashes. Evidence: `team-implementation/m4-rework-producer-evidence/`, `m4-rework-delegation-evidence/`, `m4-g1-server-evidence/`. Это bounded source proof: public manual wrappers всё ещё отвергают graph, public graph OFF, actual native SDK/live/install и full M4 не подтверждены. Остались общие cycles/fanout/join/nested regions/workspace policy.

G2 M4 domain/schema checkpoints: `17cebb47` добавил domain slice (58 scoped source checks; 565 — исторический полный набор, не результат этого checkpoint). Schema slice `c729c595`: 124/124 source checks и full DB 1245/1245; types/lint прошли. Independent R2 review `/tmp/m4-g2-data-r2-independent-review.json` — без findings. Schema P2: actual-old-source193 на тех же финальных R2-тестах — 15 expected RED + 7 controls; отдельный R1 missing/null-kind отчёт — 4 RED. Не объединять эти отчёты. R2: 22 GREEN на финальном артефакте с отдельными именем/hash; данные не удалялись. Evidence: `team-implementation/m4-g2-domain-evidence/`, `team-implementation/m4-g2-schema-evidence/`. Domain/schema checkpoints сами по себе не доказывали producer execution. Позднее bounded G2 sequential cycles source proof опубликован в `199c2676` + `7698a8c7`: SERVER 18/18 PASS (exit0), exact9 files; root final types/lint2 PASS (`m4-g2-server-source-final-types-lint.log`). Server source build3 ранее прошёл на exact6 unchanged files. Evidence: `team-implementation/m4-g2-server-evidence/`. Это bounded sequential proof: public graph остаётся OFF; general G3 fanout/join/nested/workspace policy и полный M4 остаются открыты.

G3 domain source checkpoint `6a955357`: full DOMAIN 594/594, types/lint2 passed; independent R2 review `/tmp/m4-g3-domain-independent-review-r2.json` (SHA prefix `0aeb…`) has no findings. Evidence: `team-implementation/m4-g3-domain-evidence/`, `team-implementation/m4-g3-domain-source-final-tests.json`, `m4-g3-domain-source-final-tests.log`, `m4-g3-domain-source-final-types-lint.log`. Scope is compiler/static metadata only: old three compiler implementations preserved byte-for-byte; private controller fanout-v1 caps at 1/2. It does not prove public graph enablement, actual native overlap, or DAL integration. M4/all41 remain open; public graph OFF.

MW1 manual website onboarding source is integrated as a bounded UI slice: final14 exact source files archived in `team-implementation/mw1-final-source-evidence/final-manifest.json` and `team-implementation/mw1-final-source-evidence/independent-review.json` (manifest `ac74…`, patch `f558…`, review `89d47a18…`) with no blocking findings. Repository checks: app56/56 (`team-implementation/mw1-source-tests.json`), contract17/17, types3 tasks, lint1958 files with 0 errors/0 warnings, build exit0 with compiler enabled (cache EPERM and chunk warnings only). Native IPC24 reused exact-identical files and the isolated test in `/tmp/mw1-atomic-exec-r1`; Electron is mocked, not a live installed-app proof. UI exposes manual entries for Claude Web, Kimi Web, Qwen Web, DeepSeek Web only. It adds no routable provider catalog, private per-account profile, proven account/session isolation, installed native/browser proof, or completed login; password autofill stays off. MW and M5 remain incomplete. Next MW2/UI integration needs routable provider contracts/catalog, private profile and account/host/session isolation, plus manual login/cancel/status/logout on native browser; M2b V2/session contract remains pending where required by isolation.

Новый G2 DATA access layer checkpoint `199c2676`: DAL source 37/37, DB/server type/lint 4 checks; full DB 1282 and legacy 158 are TMP-only, overlapping counts and not additive; evidence `team-implementation/m4-g2-dal-evidence/`. G2 SERVER bounded source proof finalized: exact six source files unchanged from frozen `066b…` manifest; final source tests 18/18 PASS (exit 0), root server types/lint/build 3 checks, and Guide76/types/lint 3 checks passed. Evidence: `team-implementation/m4-g2-server-evidence/`, `team-implementation/m4-g2-server-source-final-tests.json`, `m4-g2-server-source-final-tests.log`, `m4-g2-server-source-checks.log`, `m4-g2-plugin-guide-checks.log`. Bounded sequential cycles producer execution is implemented in this proof; public graph remains OFF, and general G3 fanout/join/nested/workspace policy/native SDK remain open. M2b auth worker deadline checkpoint `b5eace2a`: actual 21 checks + 4 types/lint; packaged 8 are TMP-only. Evidence: `team-implementation/m2b-auth-worker-deadline-evidence/`. M2b V2/session195/private wire, DB33 + populated migration1, and identity21/65 are TMP-only proofs, not promoted. M2b stays in_progress; no live auth or reset.

Предыдущий DATA-срез M4 опубликован в `3c4e3c13`: D → managed S → continuation того же D, точное освобождение/повторное занятие слота, сохранение frozen membership при Stop и восстановление без starvation. Focused 29/29, полный DB 1144/1144, типы/lint; независимое ревью R4 без открытых замечаний. Доказательства: `team-implementation/m4-unit2-data-evidence/`. Серверный срез опубликован в `a40fc143`: dispatcher/RPC-путь, Stop во время S, exact ACK и retained release с заменой маркера прошли финальные 64/64, типы/lint и сборку сервера. Независимое ревью P2 закрыто. Global capacity1 проверена через существующий message.dispatch hook, team/stage1 — из принятого графа. Evidence: `team-implementation/m4-unit2-server-evidence/`.

Публичный owner flow M2b опубликован в `bed6f686`: server/SDK/CLI, owner guard перед validation и защита revoke/capture от plugin credentials, `no-store` на отказах, явный nonzero CLI для failed/expired/uncertain. Серверный набор 79/79, после финальной правки типов owner HTTP 9/9, CLI 5/5, SDK 6/6, contract 1/1; семь package lint/typecheck прошли с финальным server rerun, сборки server/SDK/CLI и генерация templates прошли, server проверен после templates. Независимое ревью прежний P1 закрыло. Evidence: `team-implementation/m2b-owner-final-evidence/` и `m2b-owner-current-build.log`. Public start остаётся OFF до завершения security/recovery gate; фактические три аккаунта, orphan retirement/restart adoption и UI не закрыты. M2b timing остаётся TMP-only: pure 8, kernel 40, existing regression 7 и new process 5 — отдельные отчёты, не единый/additive suite. ACK и SIGTERM ранее RED (по одному кейсу) теперь GREEN в `/tmp/m2b-keeper-timing-r1`; production timing wiring и исходный orphan остаются открытыми/RED. Этот срез не установлен в живую IDE.

Распределение моделей для этой цели по явному правилу пользователя: `gpt-6-luna/medium` — рутина и повторяющийся код; `gpt-6.1-terra/medium` — однотипные изменения; `gpt-6.1-sol/medium` — обычный код, координатор, архитектор и оркестратор. Один владелец изменений на файл. Это правило задачи, не изменение глобального профиля IDE.

M5 creation UI сохранён в `4384cf58`: одна роль, явный каталог host/provider/model/reasoning/permission, shared SDK create, pending/error/empty/focus; focused UI20, типы и сборка прошли. В `4743709e` и `a52ba1eb` добавлен manual-v0 role editing и worker CRUD: chief immutable and unique, явные account/model назначения, caps/delegation без auto-widen и locked graph structure; 61 UI-тест, typecheck, полный app lint/build прошли. Evidence: `team-implementation/m5-role-routing-evidence/`, `team-implementation/m5-role-policy-evidence/`. В `7d78c93d` добавлены фактические public Stop REVIEW/FINAL проверки: общий server7 и финальные Stop2 (перекрываются), typecheck; до ACK claim удерживается, после ACK поздний ответ не создаёт result/origin receipt. В `a637fb81` исправлена прежняя lint-ошибка хука показа инструкций: offer16, полный app lint/types/build проходят без исключений. Evidence: `team-implementation/m5-team-create-evidence/`, `m4-chief-stop-evidence/`, `offer-quiet-evidence/`. Эти изменения ещё не установлены в локальную IDE; desktop/iOS проверка и общие M7/M8 gates открыты.

Ниже — исторический проверенный checkpoint; его числа относятся к тому снимку исходников.

Код опубликован в `767007d5` (102 файла), remote SHA и чистое дерево подтверждены. Внутренний M4 unit выполняет один настоящий chief planning → typed dispatch/yield → D; проверены raw result, освобождение слота и crash recovery, включая отозванный аккаунт D. M2b содержит private sign-in wire291, отдельный worker, durable auth192/capture fence и внутренний сервис. Начаты M5 editor инструкций существующей команды; Codex banked-reset adapter уже есть (`plugins/provider-codex/src/bridge/banked-limit-resets.ts:createCodexBankedLimitResetsAdapter`), но общий manual service/API отсутствует.

Текущие проверки: DB1129; internal graph11 и ранее применимые56 регрессий; auth/capture/session119; protocol460 с5 прежними skips, host contract101, Codex861; daemon952 с13 skips, runtime378 с1 skip; типы/lint и5builds прошли, server пересобран после последнего DB fix. Наборы перекрываются. Evidence: `team-implementation/m4-auth-verified-checks.json`, immutable archive manifest `m4-auth-verified-source-manifest.json`.

Это не завершение M4 или всех41 функций. Public graph/sign-in остаются OFF. Следующее: соединить G3 DATA/server пути с bounded compiler metadata; public graph и полное M4 acceptance остаются заблокированы до следующих gates; bounded rejected-stage rework уже имеет свой source proof. В M2b остаются публичный owner flow, revoke/restart recovery и фактическая multi-account приёмка. M5 полный graph UI и остальные panels, M6 central manual/auto service/scheduler, MW, M7 и M8 сохраняются; новые M5 role-routing slices не закрывают M5 или все41 критерий. Для M2b timing остаются TMP-only отдельные наборы и production wiring/orphan recovery; для M6 Codex adapter существует, но общий manual/auto service и API ещё отсутствуют. Новый R1 core guard global one-shot compatibility P1 HOLD не применялся к репозиторию; scope сужен к host + deadline. Actual manager, remote CAS, enrollment и rollover остаются открыты. Реальные сбросы агентами запрещены по последнему уточнению пользователя.

Ниже сохранены исходные этапы и исторические source gates; прежние количества проверок не заменяют текущие evidence.

## Видимые этапы

M1 завершён как ограниченный архитектурный этап: выбран существующий core, проверены root→worker→reviewer, shared admission, scoped Stop, инструкции, raw results/verification и доставка результата в исходный диалог без нового inference. Матрица crash/restart/Stop проверена на сохранённой SQLite с новыми серверными службами. Последние проверки: 951 DB, 365 выбранных серверных сценариев и 13 проверок проекции; focused-наборы входят в эти числа. Полный backend всех41 функций не объявлен готовым. Минимальный M2a gate также проверен: закреплённый аккаунт и effective nativeDirect route проходят start/queue/models/resume/restart; дальнейшая пользовательская вертикаль относится к M3. [Реализация и доказательства](../../docs/plans/agent-team-runtime.md), [принятый ADR](../../docs/plans/agent-team-runtime-adr.md).

- AIDE-1 — основная задача: завершение макета и полный план реализации.
- AIDE-2 — закрыть интерактивный макет (завершено).
- AIDE-3 — полная карта функционала и пробелов.
- AIDE-4 — архитектура, данные и контракты.
- AIDE-5 — этапы реализации и зависимости.
- AIDE-6 — тестирование, отладка и приёмка.
- AIDE-7 — свести и независимо проверить полный план.
- AIDE-8 — OpenRouter/OpenCode: интеграция исходников завершена; установка в живую IDE не выполнялась.

Задачи ведутся в BB Tasks, проект AIDE. У каждой есть отдельный критерий готовности. Статусы меняются по фактическим результатам, а не по наличию формы в макете.

## План реализации после завершения подготовки

Уточнение пользователя от 07.12.2026: агентам запрещено применять реальные сбросы лимитов пользователя, в том числе ради QA/M8. Реализация и проверки сбросов выполняются на fake/synthetic adapters; реальный consume/redeem запускает только сам пользователь отдельным действием в продукте. Автосброс OFF по умолчанию, включается только пользователем; в его локальной установке агенты его не включают. Это ограничение имеет приоритет над прежним разрешением live reset и не отменяет остальной план.

Актуальный авторизованный объём (07.12.2026) включает обновление существующей локальной IDE пользователя, реальные входы, работу настроенных подключений и функциональные проверки, включая inference/расход квот. Применение реальных сбросов агентами исключено последующим уточнением пользователя. Прежний общий запрет на эти действия и требование отдельного разрешения на их включение в план отменены. Продуктовые подтверждения, ручные шаги sign-in, exact account/scope/capability guards, запрет утечки секретов и существующие Stop/idempotency/consumption fences сохраняются. Это изменение будущего scope, не утверждение, что live/update уже выполнены.

Реализация ведётся в AIDE-9. M3 завершён как bounded source gate и опубликован в `d6eb3df07b869830fc9b0f2dec87c75fac7ab5b8` (92 файла): remote SHA и чистое дерево подтверждены координатором. Scope: одна роль/один явный аккаунт/reuse environment, реальный synthetic native RPC, результат один раз в том же origin, replay/reopen и scoped Stop; это не live или полная продуктовая приёмка. M2b — in_progress: native-profile source cut опубликован, sign-in/auth setup, usage/reset conformance и полный UI открыты. M4 — in_progress: G3 domain/compiler-static-metadata bounded source proof опубликован в `6a955357`; следующий этап — G3 DATA/server connected integration по [контракту графа](../../docs/plans/agent-team-graph-execution.md), не public graph rollout. M2b V2 остаётся pending. Все41 полных функциональных критериев остаются открытыми.

- AIDE-10 / M1 — небольшой архитектурный spike, ADR, единые контракты и генерируемые миграции. Сначала проверить самый короткий путь через существующий core; workflow adapter или shared primitive выбирать только по доказанной необходимости.
- AIDE-11 / M2a — один явный account binding, effective route и защита от Account Pooler fallback/parent proxy. Это основа ранней вертикали.
- AIDE-12 / M2b — in_progress: полный реестр аккаунтов, три независимых Codex-профиля на одном ПК, model/usage/reset/resume conformance. Идёт параллельно развитию команд после M2a.
- AIDE-13 / M3 — done (bounded source): обычное сообщение проекта выполняет одна роль команды, результат возвращается в тот же диалог; инструкции, Stop и дедупликация работают по-настоящему.
- AIDE-14 / M4 — in_progress: полный граф: успех, ошибка, возврат на доработку, параллельность, попытки, отмена и восстановление после рестарта без повторного inference.
- AIDE-15 / M5 — весь согласованный интерфейс и панели на реальных сервисах, включая явные Helper, Advisor, Memory и Search work packages.
- AIDE-16 / M6 — scheduler-команды, реальные usage/окна/ручной сброс и per-account автосброс с общей защитой от повторного расхода.
- AIDE-17 / MW — MW1 добавил только четыре manual website entries (Claude/Kimi/Qwen/DeepSeek Web); routable catalog, private profiles, isolation, native installed proof и login не закрыты. Следующий MW2/UI этап: provider routing contracts/catalog, account/host/session isolation и manual login/cancel/status/logout. Автоввод сохранённых паролей остаётся отключённым.
- AIDE-18 / M7 — интеграционная отладка, регрессии, performance, миграции и реальные изолированные DMG/DEB fresh-start/upgrade проверки с полным профилем.
- AIDE-20 / M8 — planned, после M7: обновить существующую локальную IDE пользователя, проверить код и весь реализованный41-function functional matrix на настоящих настроенных подключениях; сохранить private backup/rollback/provenance и подготовить DMG/DEB/EXE readiness без выдуманной приёмки трёх платформ.

Ранний полезный результат: M0 → M1 → M2a → M3. Полные три аккаунта и WEB не задерживают первую проверяемую вертикаль одной роли, но обязательны до выпуска соответствующих возможностей. [Точные зависимости и карта всех41 функций](delivery-plan.json), [архитектура и критерии этапов](architecture-proposal.md).

## Граница первого этапа

Макет должен показать весь согласованный сценарий: команда проекта получает обычное сообщение из диалога; роли имеют собственные инструкции; граф поддерживает произвольные крепления, направление, переходы по успеху и ошибке; очередь, Stop, повторы и анимации работают независимо. Нужно завершить новые настройки автосброса и уровней рассуждений, показать отдельные OpenCode/OpenRouter, проверить сохранение и восстановление состояния. Авторизация и выполнение в макете остаются локальной демонстрацией.

Дизайн зафиксирован как проверяемая спецификация поведения. Все41 функции сопоставлены с существующими слоями IDE, пробелами и этапами реализации. Проверки макета не заменяют проверки будущего backend.

## Обязательный охват плана

Проекты и диалоги; composer, модель/аккаунт/рассуждения/навыки; файлы, diff, терминал и браузер; команды, роли, задачи, направленные условные связи, очередь, параллельность, повторы и отмена; память и инструкции; провайдеры и несколько аккаунтов на одном ПК; использование, лимиты и ручной/автоматический сброс; автоматизации; поиск, настройки, экспорт, миграция и восстановление; доступность, клавиатура и reduced motion.

Для каждого пункта нужны: пользовательский сценарий, источник в макете, существующий реальный механизм с путём в коде, недостающая часть, целевой контракт, зависимости, тесты и критерий приёмки. Неизвестное отмечается явно.

## Архитектурные вопросы, которые нужно закрыть

1. Где сохраняются определения команд, роли, граф и их версии; как проект выбирает команду по умолчанию.
2. Как связаны сообщение, запрос команды, задача, попытка и native provider thread; как избежать дублей при повторной доставке и перезапуске.
3. Как диспетчер использует существующие lifecycle/runtime и ограничения параллельности; как изолируются Stop, ошибка и повтор конкретной ветки.
4. Как фиксируются инструкции и параметры ролей на принятом запросе; что применяется при retry, restart и редактировании настроек во время работы.
5. Как выбрать конкретный аккаунт для диалога/роли, изолировать native Codex homes и защитить resume от подмены аккаунта.
6. Какие реальные события питают карточки и линии графа; анимация не должна угадывать маршрут или задерживать бизнес-статус.
7. Откуда берутся доступные уровни рассуждений для каждой модели; неподдерживаемые уровни не отправляются провайдеру.
8. Как читаются лимиты и расходуются сбросы; для автоматики нужны явное включение, известный остаток, защита от дублей и отключение при неизвестном результате.
9. Какие поля и API должны пройти через server, host daemon, SDK, CLI и UI; где требуется версия протокола и миграция БД.
10. Как обеспечиваются безопасные логи, диагностика по request/task/execution ID, воспроизведение ошибок, совместимость и откат.

## Входные материалы

- [Функциональная инвентаризация](feature-inventory.md) — подготовлена Codex-субагентом.
- [Предложение архитектуры](architecture-proposal.md) — подготовлено Codex-субагентом, revision3 учитывает повторное ревью.
- [Инструкции ролей Codex](codex-role-instructions.md) — исследование фактической передачи в native bridge.
- [Контракт диалог → команда](../../design/ai-ide-prototype/CHAT-TO-TEAM.md).
- [Контракт инструкций](../../design/ai-ide-prototype/ROLE-INSTRUCTIONS.md).
- [Контракт движения](../../design/ai-ide-prototype/MOTION.md).
- [Три аккаунта Codex](../codex-three-accounts-code.md).
- [Возможности ручного сброса](../manual-limit-resets.md).
- [Расширенная проверка сбросов по маршрутам провайдеров](../provider-reset-audit-2026-12-07.md) — 26 маршрутов; без доступа к аккаунтам или применения сбросов. В M6 capability определяется владельцем квоты и способом подключения, а не названием клиента; Claude UI-only, unknown grants и платные/плановые восстановления сохраняют разные состояния.

Все перечисленные исследовательские артефакты проверены координатором и записаны. [Первое ревью](plan-review-r1.md) нашло3P1 и1P2; [повторное ревью](plan-review-r2.md) закрыло все4 на уровне плана. Это не приёмка реализации. Матрица [delivery-plan.json](delivery-plan.json) связывает каждую функцию с milestone, существующим сервисом, недостающей работой и тестами.

## Что уже подтверждено

OpenRouter/OpenCode интегрированы в bb-ide-design поверх прежних правок. Проверки типов, связанных тестов, сборок и холодного запуска с синтетическим CLI прошли; независимая сверка сохранила все посторонние изменения. Это не проверка реального входа, квоты или живого API. WEB остаётся отдельной подготовленной веткой с ручным входом; автоматический ввод сохранённых паролей отключён.

## Условие готовности полного плана

Ни один согласованный сценарий не потерян; существующий код отделён от имитаций; порядок реализации учитывает зависимости; определены API/данные/миграции и права; каждый этап заканчивается наблюдаемым результатом и проверкой; описаны ошибки, отмена, восстановление, отладка и выпуск. Следующий этап реализации начинается по этому плану, а не прямым переносом демонстрационной логики в production.


## M8 — фактическая интеграция в локальную IDE

M7 остаётся изолированным package/fault/migration preflight. После него M8/AIDE-20 обновляет именно существующую IDE, фиксируя source/build/server/daemon/plugins/profile/PID/порты до и после штатного перезапуска. До обновления нужны private backup установки и данных и проверенный путь восстановления; сохраняются проекты, история, настройки, skills/MCP, плагины, подключения и секреты без публикации личных данных. Rollback сохраняет queue/ledger и необратимые внешние outcomes.

M8 включает code review и UI/SDK/CLI/runtime/fault/live-configured проверки всех41 функций с исправлениями и регрессиями, а не только новый макет или отдельный сервер. Недоступные внешние условия отмечаются blocked/untested, а не passed; fake unit/fault/restart проверки не отменяются. Далее готовится platform/build/test матрица DMG/DEB/EXE с полным актуальным distributable profile/assets/plugins, provenance, fresh-install/populated upgrade/restart/rollback и явными gaps подписи/notarization/непроверенных платформ. Ни M8, ни все три установщика этим документом не объявлены готовыми. Все41 feature IDs/статусы и существующие незавершённые gates сохраняются.
