# Архитектурный план реализации AI IDE после закрытия макета

Статус: предложение по прочитанному исходному коду, 06.12.2026. Только план; production-код, профили, auth, API провайдеров и тесты не запускались. Репозиторий: `bb-ide-design`. Договорённости макета: `design/ai-ide-prototype/{README,CHAT-TO-TEAM,ROLE-INSTRUCTIONS,MOTION}.md`, `app.js`, `instructions.js`.

## 1. Основное решение и границы

Уточнение пользователя от 07.12.2026: агентам запрещено применять реальные сбросы лимитов пользователя, в том числе ради QA/M8. Реализация и проверки сбросов выполняются на fake/synthetic adapters; реальный consume/redeem запускает только сам пользователь отдельным действием в продукте. Автосброс OFF по умолчанию, включается только пользователем; в его локальной установке агенты его не включают. Это ограничение имеет приоритет над прежним разрешением live reset и не отменяет остальной план.

Актуальный авторизованный объём (07.12.2026) включает обновление существующей локальной IDE пользователя, реальные входы, работу настроенных подключений и функциональные проверки, включая inference/расход квот. Применение реальных сбросов агентами исключено последующим уточнением пользователя. Прежний общий запрет на эти действия и требование отдельного разрешения на их включение в план отменены. Продуктовые подтверждения, ручные шаги sign-in, exact account/scope/capability guards, запрет утечки секретов и существующие Stop/idempotency/consumption fences сохраняются. Это изменение будущего scope, не утверждение, что live/update уже выполнены.

Реализовать принятый интерфейс поверх существующего жизненного цикла сообщений, очереди и provider sessions. Существующий workflow service — один из кандидатов повторного использования после узкого spike, а не обязательный второй store для команд. Команда — серверная политика маршрутизации обычного сообщения проекта и версионируемая конфигурация исполнения. Граф — редактируемая схема команды плюс проекция реальных task/execution events. SVG-анимация не управляет очередью и не свидетельствует о старте модели.

Сервер владеет default team проекта, разрешением конфигурации, инструкциями, бюджетами, маршрутизацией, stop/retry и persisted lineage. Host daemon владеет локальным runtime, запуском provider bridge, изолированным account home, процессами, файловыми операциями и сырыми показаниями quota. Provider plugin переводит возможности конкретного продукта в общий контракт и не решает продуктовую политику. UI, SDK и CLI используют один application service; выбор persistence/runtime adapter фиксируется после сравнения ниже.

Не создавать второй исполнитель чатов или отдельный runtime команд в браузере. В прототипе localStorage, таймеры и ручная смена статуса являются учебными механизмами; переносить их в production как authority нельзя. Готовые формы, геометрию, клавиатурные сценарии и motion можно адаптировать к существующей UI-системе.

OpenRouter/OpenCode R2 уже находятся в `bb-ide-design`; это исходная база плана, не будущий merge. WEB-подключения из подготовленной ветки `bb-provider-connections` уже входят в разрешённый пользователем полный scope. План включает их исследованную интеграцию и проверки; повторное разрешение на саму возможность не требуется. Вход остаётся ручным в соответствующем provider flow; автоматизация паролей не поддержана и в этот план не включена. Текущее задание остаётся планированием: merge, запуск браузера и auth здесь не выполняются.

## 2. Что подтверждено кодом и повторно используется

| Участок | Доказательство | Как использовать и что ещё требуется |
| --- | --- | --- |
| Server/daemon policy boundary, wire compatibility, SDK/CLI parity | `bb-ide-design/AGENTS.md` | Сохранить разделение; изменения смысла/полей wire требуют protocol bump либо явно проверенной совместимости. |
| Принятие сообщения и транзакционные точки расширения | `apps/server/src/services/threads/thread-send.ts`: `beforeAppendInTransaction`, `appendAndQueueSendThreadMessage`, `ClientTurnRequestId`, resolved execution, lifecycle imports | Вставить default-team routing до dispatch, но сохранить обычный message/request и тот же публичный send path. |
| Очередь, dependency admission, host policy, session binding | `dispatch-attempt.ts`, `queued-task-dependencies.ts`, `queued-message-provider.ts`, `queued-message-provider-switch.ts` | Использовать существующие claims, wait reasons, host admission и provider transition guards; добавить request/task lineage. |
| Persisted task lifecycle | `packages/db/src/schema.ts`: `queued_thread_messages`, `queued_task_runs` | Уже есть claimToken, retry provenance, dependencies, originalRequestId/requestId/providerId/providerSessionId/turnId и DB checks; не создавать shadow queue команд. |
| Повтор и uncertain dispatch | `turn-retry.ts`, `turn-failed.ts`, `thread-session-guard.ts` | Сохранить at-most-one live retry и исходный execution tuple; uncertain acceptance не превращать в слепой повтор исходного ввода. |
| Stop/restart race regression fixtures | `apps/server/test/threads/{thread-stop-races,thread-stop-retry,restart-resume}.test.ts`, `send-queue-interleavings/*`; daemon `test/command/thread-stop-races.test.ts` | Расширить существующие межслойные таблицы событий командными request scopes. Эти тесты прочитаны как база, сейчас не запускались. |
| Durable workflows и дочерние потоки | `plugins/workflows/src/{service,data,runtime,types}.ts` | Есть runs/calls, worker ownership, child attachment, notification retries, bounded concurrency, cancellation и recovery. Рассмотреть переиспользование agent-call path и durable delivery на spike наравне с прямым core path; подключать plugin DB только при доказанной пользе. Не считать текущий replay готовым pause/resume графа: `recoverInterruptedRuns` отменяет незавершённые calls и возвращает run в queued. |
| Граф фактической активности | `plugins/agent-graph/{server.ts,shared.ts,timeline.ts}` | Уже есть projection timeline→nodes, SDK subscription и realtime invalidation. Добавить team/task/edge identity и cursor updates; не строить независимый опрос runtime из UI. |
| Account-aware usage | `plugins/provider-usage/usage-source-contract.ts` | `accountKey` — provider-issued quota identity, не email/label; unknown accounts не сливаются. Есть отдельные list/fetch/refresh и observedAt. Добавить reset capability без подмены refresh действием reset. |
| Codex home в существующем bridge | `plugins/provider-codex/src/{codex-home.ts,bridge/bridge.ts,bridge/bridge.codex-home.test.ts}` | Home передаётся через session env; есть source tests concurrent homes, resume/fork, model list и rebuild при смене home. Готового persisted AccountBinding это не доказывает. Текущий допустимый rebuild при смене home должен получить продуктовый guard для закреплённого аккаунта. |
| Resume session guard | `apps/host-daemon/src/command-handlers/thread.ts`: `resumeThreadRuntimeIfMissing`, `requireMatchingProviderSession`; `packages/domain/src/provider-types.ts`: `providerSessionSourceSchema` | Сейчас идентичность включает providerId/providerSessionId. Расширить до exact host/account binding и проверять до resume/fork/start. |
| Standalone OpenRouter | `plugins/provider-openrouter/src/connection.ts` | Уже имеется собственный provider id, secret setting, привязка ключа к одному host и CLI status/connect/disconnect. Не передавать ключ в OpenCode/иные runtime как общий fallback. |
| Standalone OpenCode ACP | `plugins/provider-acp/src/opencode-connection.ts`, `native-roots/opencode.ts` | Native `opencode acp`; явный native login terminal; custom launch требует собственного login path. Не считать OpenCode аккаунтом OpenRouter. |
| Автоматизации | `plugins/automations/src/{service,run,sweep,provider-permissions,rpc,cli}.ts` | Реальный schedule/run path вместо таймера прототипа; команда становится явной сохранённой execution target. |
| UI surfaces и документация | `apps/app/src/views/thread-detail/*`, `docs/cli-guide-and-skill.md`, `docs/api_to_audit.md` | Интегрировать в имеющийся composer/drafts/sidebar/panels. Public APIs имеют experimental_ prefix, first-party-only plumbing — internal_DO_NOT_USE_. Core вызывает тот же API. |

## 3. Целевые контракты данных

Ниже — модель ответственности, а не утверждение о готовых таблицах. Названия и расположение окончательно закрепить ADR после проверки schema ownership. Командная конфигурация и request acceptance должны иметь одного владельца; плагин не должен обходить core admission.

### Конфигурация

- `Team`: id, projectId, name, revision, instructions `{rules, revision}`, status/archivedAt. Стабильный ID не меняется при переименовании.
- `TeamRole`: id, teamId, name/kind, revision, providerId, modelId, reasoning, serviceTier, accountBindingId, environment/workspace intent, permissions reference, instructions `{systemPrompt,rules,revision}`. Новая роль не получает модель молча.
- `TeamEdge`: id, teamId, fromRoleId, toRoleId, trigger success/failure, typed condition, optional priority/join policy, four-sided anchors/geometry. Текст role instructions не меняет edges или trigger.
- `ProjectExecutionTarget`: projectId→singleAgent/defaultTeamId, revision. Несколько команд проекта допустимы, default выбирается явно; имена не используются для связывания. Отключение команды меняет только будущие acceptance.
- `AccountBinding`: opaque id, hostId, providerId, localProfileId, bindingRevision, capabilities/status, safe label. LocalProfileId разрешается daemon в конкретный canonical home/credential handle. Секреты и содержимое auth остаются вне server DTO и diagnostics. Quota `accountKey` хранится отдельно от execution binding.

### Запрос, задача, попытка

- `TeamRequest`: id, projectId, originThreadId, origin message/event identity, client idempotency key + normalized payload hash, teamId + immutable configuration revision/snapshot, acceptedAt, status, cancellation generation, retryOfRequestId, instructionRequest.
- `TeamTask`: id, requestId, rootTaskId, parent/sourceTaskId, roleId, routeEdgeId, routeOutcome, routeOrdinal/branch identity, dependencies, generatedByRoute, queuedMessageId/workflowCallId/childThreadId references, status/version. Связь с одним реальным queued task/call обязательна при admission; UI-only working недопустим.
- `TeamExecution`: id, taskId, attempt, requestId, exact providerId/model/reasoning/tier/accountBindingId+revision/hostId/providerSessionId/providerThreadId, client turn request ID и actual turn ID, policy decision reference, instruction snapshot, accepted/started/settled times, result/artifact refs и typed error.
- `TeamEvent`: request/task/execution identity, monotonic sequence, event type/schemaVersion, causation eventId/commandId, time, bounded redacted payload. События нативного провайдера сохраняются в имеющемся timeline, командные события ссылаются на них; дублировать все token deltas в отдельную историю не нужно.
- `ResetOperation`: id, accountBindingId+revision, hostId/providerId/accountKey, idempotencyKey, capability revision, covered windows/grant reference, accepted/pending/outcome/unknown, authorization/policy reference, last observed usage reference, timestamps. Это журнал расходования, не источник истины о балансе провайдера.

Однозначно различать TeamRequest id, существующий `ClientTurnRequestId`, native providerThreadId и turnId. Не использовать один произвольный requestId вместо всех сущностей. История сохраняет полные snapshot texts; `task.execution` остаётся строковым ID, не вложенным снимком.

### Идемпотентность и транзакции

Принятие одного Enter атомарно сохраняет исходное сообщение, TeamRequest, исходную задачу, snapshot и событие/outbox. Повтор того же key+payload возвращает тот же результат; key с иным payload даёт conflict. Уникальность — scope+client key и источник сообщения→request. Root не пересоздаётся при reconnect/render/reload/reset учебных данных.

Переход по ребру атомарно фиксирует terminal execution и один route delivery на `(sourceExecutionId, edgeId, outcome, ordinal)`; дублирующий event не создаёт вторую задачу. Attempt имеет уникальность `(taskId,attempt)`; CAS/version/claim token отбрасывают late callbacks старой попытки. У request/event indexes — targeted project/status/cursor queries и реальные FK/checks, а не полный scan таблиц.

`plugins/workflows` имеет собственный SQLite store, а core queue — Drizzle DB. Нельзя обещать общую SQL-транзакцию между ними. Второй store не является требованием команд: до выбора выполнить малый архитектурный spike с одной ролью и одним handoff на fake provider, не строя новый универсальный state engine.

Сравнить три конкретных варианта:

| Вариант | Что остаётся одним владельцем | Когда выбирать | Что доказывает spike |
| --- | --- | --- | --- |
| Core-owned team domain → существующие thread lifecycle/queue | Core DB хранит конфигурацию/lineage, existing queue/thread lifecycle запускает роли; workflows не подключается | Если queued tasks, зависимости, child threads и текущие lifecycle services покрывают вертикаль с небольшим team orchestration policy | Acceptance+root task атомарны в core; один handoff/notification после restart; нет параллельной очереди/дублированного scheduler; разумный объём extension existing services |
| Team adapter → существующий workflow service | Core владеет acceptance/default target; workflow store — собственными runs/calls, core хранит корреляцию | Если нужны уже реализованные worker ownership/structured output/replay/budget возможности, а дополнительная commit boundary оправдана | Durable outbox/inbox и receipt не теряют/не дублируют child dispatch; plugin disabled/restart и core restart имеют определённый outcome; можно сохранить snapshot/stop fences через SDK без обхода core policy |
| Узкий shared dispatch primitive, извлечённый из существующего пути | Один primitive для admission/claim/stop/settlement используют core и workflows; domain ownership остаётся явным | Только если первые два варианта выявили реальную повторяемую логику/контрактный пробел и extraction меньше дублирования | Оба существующих caller используют один primitive и одну conformance matrix, backward compatibility сохранена; extraction не превращается в новый generic workflow/state engine |

Критерии выбора: минимальная новая stateful инфраструктура, одна authority на request/task/attempt, сохранение существующих thread guards, полная доставка снимка и exact account binding, stop/retry fairness, SDK/CLI parity, понятная recovery и ограниченный diff. Начать spike с прямого core-owned пути как наименьшего количества компонентов, но не объявлять победителя до результатов. Workflows reuse означает reuse полезного существующего кода/контрактов, а не обязательное подключение всего plugin runtime.

Crash matrix spike: падение после acceptance до enqueue; после queue claim до provider ACK; после ACK до сохранения native identity; после terminal результата до handoff; после handoff до origin notification; stop одновременно с каждым commit. Для каждого случая проверить persistent evidence, точку reconciliation и отсутствие второго inference. Core-owned вариант использует существующие транзакции/queue claim semantics; adapter-вариант обязан дополнительно доказать cross-DB replay через один correlation/idempotency key. Если external acceptance неизвестно, статус uncertain и reconciliation, а не новая слепая попытка. Итог spike — короткий ADR с таблицей evidence и выбранным вариантом; непройденный кандидат отклоняется без полноценной реализации альтернативного ядра.

## 4. Поведение выполнения

### Обычный диалог проекта

Серверный send boundary разрешает target один раз. Для default team сохраняет обычное сообщение и запускает request автоматически; header/composer показывает команду. Результат и live status приходят в тот же origin thread. Переход на граф необязателен. Для проекта без default team действует прежний single-agent path.

Недоступный provider/account/model не заменяется другим. Текст и attachments сохраняются в существующем draft/accepted-but-blocked запросе с явной причиной и ссылкой настройки; повтор после настройки — явная операция с документированной семантикой snapshot. При изменении default team уже принятый request использует старый snapshot. Output delivery к origin — durable, дедуплицируется и повторяется отдельно от inference; недоступный/удалённый origin помечается undeliverable, не перезапускает вычисление.

### Граф и очередь

Domain statuses: accepted/blocked/queued/running/paused/stopping/succeeded/failed/stopped с явными переходами. UI может показывать `working` как метку running. `draining` — локальная presentation-фаза ухода уже выпущенных точек после terminal event, не состояние backend execution. Ошибка остаётся видимой. Edge activity key содержит requestId+taskId+executionId+attempt+edgeId; несколько задач одного ребра независимы.

Схему команды фиксировать на acceptance. Явные success/failure и возврат на доработку разрешаются в snapshot. Для cycles нужны maxSteps/maxAttempts/deadline и policy/budget gate, а для fanout/join — typed semantics, иначе возможны бесконечные loops и ложное completion. Завершение request определяется terminal задачами/ожидаемыми ветвями, а не пустотой текущего UI списка. Отсутствие известной реальной линии даёт только подсветку карточки и объяснение.

### Stop, pause, retry и рестарт

Stop из чата адресует конкретный TeamRequest и его descendants: atomically terminal cancellation intent/generation, отмена неclaimed queue, остановка существующих child runtimes, затем подтверждение settlement. UI реагирует немедленно статусом stopping, не утверждает, что удалённый процесс уже завершён. Остановка команды охватывает её активные requests; другие диалоги/команды продолжаются. Stop одной задачи не должен останавливать unrelated tasks.

Race stop↔start/terminal/route/retry решается транзакционным fence: после stop нельзя принять новую дочернюю задачу от late success. Lease/claim перехватывается только разрешённым recovery path. Stop↔retry не создаёт два live attempts. Принятый native turn с неизвестным результатом сначала reconciles; клиентский timeout не равен провалу модели.

Pause прекращает admission новых шагов; поведение уже running execution задаётся явно как cooperative drain, если provider не имеет pause. Resume сохраняет исходный snapshot. Явный пользовательский повтор цепочки создаёт новый TeamRequest и новый snapshot, с retryOfRequestId. Техническая повторная доставка сохраняет request/idempotency key, а provider retry создаёт execution attempt и использует snapshot исходного request. Это три разные операции.

На рестарте сначала восстановить queue claims, фактическую session identity/turn outcome и stopped intent. Только затем admission. Если выбран workflow adapter, ограничить его replay ledger checkpoints, чтобы уже завершённые steps и notifications не повторялись; при core-owned пути использовать существующее queue/thread recovery с теми же инвариантами. Не включать автоматический replay учебной истории. Recovery policy и возможное ручное продолжение видны в diagnostics.

## 5. Инструкции ролей и права

Нормализация CRLF→LF, обычный текст, systemPrompt≤20000 символов, team/role rules≤10000, empty string не стирает общий слой. Revision повышается только при успешном изменении нормализованного текста; optimistic concurrency через expectedRevision не позволяет потерять чужую правку. Смена provider/model не стирает instructions/черновик и не повышает instruction revision.

`instructionRequest` schemaVersion=1 фиксирует requestId/time/teamId, полные team/role texts+revisions и исходную задачу. Перед каждым реальным dispatch `executionInstructions` сохраняет executionId/attempt/roleId, выбранные тексты из этого snapshot и task step input. Последующая правка роли не меняет chain; отсутствующая в snapshot роль блокирует dispatch с требованием нового request. Legacy — пустые строки/revision=0, старая история без снимка показывает «Инструкции не зафиксированы». team.memory не становится rules, специализация по имени не генерируется.

Композиция пользовательского контекста: проект→команда→роль→task+typed previous result. Это порядок специализации и отображения слоёв продукта, не обещание технического приоритета над всеми нативными AGENTS. В Codex существующий append переводится в `developerInstructions`, тогда как нативные repo AGENTS могут находиться в user context. При таком транспорте утверждать, что любой AGENTS семантически выше пользовательского role prompt, неверно. До вертикали зафиксировать ADR: role bundle как user context, если требуется не повышать пользовательский текст над native user context; либо явно ограниченное developer-размещение с честным описанием приоритета и обязательными запретами вне промпта. Задача и вывод предыдущего агента всегда остаются user input и не повышаются до developer. Ни `replace`/`baseInstructions`, ни `model_instructions_file`, ни переписывание AGENTS/global custom-instructions для обычной роли не применяются.

Глобальные/BB/workspace источники сохраняются и runtime заново применяет текущую policy; полное нативное AGENTS discovery сервером не доказано. Preview различает известные BB-файлы и неизвестный native-final-prompt. Permission resolution остаётся в существующем серверном пути; итог не шире разрешённого runtime intersection. Инструкции не добавляют tools, provider entitlement, filesystem roots или бюджет. Snapshot хранит исторический пользовательский контекст, но не делает исторические permissions вечным разрешением.

### Обязательные guards доставки инструкций в Codex

Дополнительное read-only исследование `research/implementation-plan/codex-role-instructions.md` показывает реальные пробелы, которые нельзя закрыть одним `instructions.js`:

- `plugins/provider-codex/src/bridge/bridge.ts` constructionSignature сейчас не включает instructions/instructionMode; native turn/start и turn/steer не применяют developer/base overrides. Изменение только текста не гарантирует обновления live session. Пронести typed snapshot identity через queue/server command/resumeContext и сравнивать composed identity перед dispatch; при различии idle session явно rebuild/resume с нужным снимком. Active steer сохраняет снимок текущего execution.
- В runtime restoration сейчас возможен fallback на currentConfig.instructions, а обычный runTurn обновляет options/env без гарантии обновления сохранённой instructions config. Restore/retry/fork должен брать persisted execution snapshot и его identity; текущие изменённые role texts не подставляются. Required global/runtime layers пересобираются отдельно и получают отдельную provenance.
- Не использовать один live native thread для разных ролей одновременно. Выбрать изолированную history на role/request либо новую native session на execution; это минимальное решение вертикали, а не поздний UI пункт. Независимые request не должны смешивать роль/память истории.
- Plugin `contributeInstructions` сейчас обрезает вклад до 32768 UTF-16 (`thread-runtime-config.ts`, `packages/plugin-sdk/src/internal/host-policy.ts`), а три разрешённых поля team+role суммарно дают 40000 ещё без разделителей и обязательных BB layers. Запретить silent truncation: проверять aggregate instruction budget до admission/dispatch по реальному transport route; явно отклонять превышение, не отбрасывать хвост и не вытеснять общую policy. Не маскировать проблему произвольным разрезанием на несколько вкладов.
- Различать authored text/hash и фактическую composed/transport identity после trim и добавления runtime layers. Сохранять достаточные тексты для восстановления, version/model capability failure делать явным. Очередь/prepared/dispatched/accepted/native turn started — отдельные подтверждения, не одно обещание «роль получила инструкции».

Эти guards — gate M3 для одной роли, прежде масштабирования команд. Тесты text-only update, crash/restore/retry/fork, active steer, instruction budget boundaries и отсутствия AGENTS/config writes обязательны для выбранного транспорта.

Preview показывает реальные источники/revisions, незагруженный проектный слой и будущий task layer без выдуманного hidden runtime prompt. Diagnostics с full snapshot доступны только явной локальной команде/с нужным доступом, не входят в generic logs/export по умолчанию.

## 6. Аккаунты: точное закрепление на host

Критерий: три Codex profiles на одном host и одноимённые profiles на другом host остаются различными. Выбор сохраняется на conversation/role и фиксируется в execution snapshot; UI default применяется только к новым conversation/request. Binding включает host identity; перенос workspace на другой host требует проверки доступного эквивалента, а не совпадения имени.

Daemon canonicalizes локальный home и проверяет profile ownership/capability. Runtime launch/resume/model catalog/usage/reset получают один и тот же binding context. Не менять глобальный process.env или HOME для переключения аккаунта. Секретные пути разрешаются локально; opaque profile ID/handle достаточен серверу. Inherited default home разрешён только как явно выбранный legacy/default binding.

Binding фиксирует также `routeMode`: `nativeDirect` (конкретный native аккаунт), `poolPinned` (конкретный аккаунт пула без fallback) либо явно выбранный `autoPool` (пул с разрешённым переключением). Это разные режимы, а не синонимы профиля. В текущем коде `account-pool` через `contributeEnv` направляет Codex на hub, а hub может выбрать другой аккаунт при исчерпании; один CODEX_HOME не защищает от этого маршрута. Для nativeDirect применяется scoped bypass пула, для poolPinned требуется новый настоящий pin и запрет fallback; пока pin не реализован, такой режим недоступен. Глобальные настройки пула не меняются ради одной роли. После всех env/plugin contributions проверяется эффективный transport/provider endpoint и связанная account identity. Inherited parent proxy/env не должен обойти выбранный режим. Model list, usage, reset и inference получают ту же effective identity; расхождение блокирует dispatch. autoPool не выдаётся за закреплённый аккаунт. Уже M2a проверяет включённый пул, inherited hub env, смену priority/credit и отсутствие fallback; M2b расширяет эту же матрицу на три аккаунта.

Resume/fork сверяет persisted `(host,provider,accountBindingId,bindingRevision,providerSessionId,providerThreadId)` до provider call. Изменение/удаление profile, логин другим account в том же home или несовпадение trusted account fingerprint даёт binding_changed, не silently continues. Account fingerprint опционален до получения проверенного provider identity; email не является security key. Невозможность подтвердить identity видна отдельно от auth failure. Explicit account migration создаёт новую session/generation с reviewable provenance и поддержкой provider; не использует случайный текущий default.

Существующий Codex bridge умеет rebuild при изменённом home; этот механизм оставляется как runtime primitive, но product guard не должен позволить resume старой session под иным закреплённым аккаунтом. На уровне команды provider/model/account валидируются отдельно. Capabilities различаются: подписочный CLI/ACP, local Ollama и API не получают общий вымышленный OAuth flow.

## 7. Лимиты и ручные сбросы

Основа — локальное исследование `research/manual-limit-resets.md` (05.12.2026), не live capability этой машины. Перед реализацией проверить supported installed bridge version и форму официального протокола. Результат исследования не гарантирует выдачу grants текущему пользователю.

Расширить usage contract полями capability state, availableResets nullable, expiry/coverage и source observation. Unknown — «—», подтверждённый 0 — ноль. Scheduled window reset, refresh readings, banked free reset и покупка credits — отдельные сущности. При неподдерживаемом адаптере прямое consume отсутствует; ссылка официального Usage не означает выполненный reset.

Для каждого аккаунта оба экрана — «Модели и аккаунты» и «Расход и лимиты» — показывают одинаковые данные общего scoped-наблюдения в двух независимых окнах: «За 5 часов» и «За неделю». У каждого отдельные remaining/limit, `resetsAt`, account identity, фактические `windowDuration`, quota resource/scope/coverage, source и `observedAt`/freshness. Эти сведения сообщает provider adapter; не выводить их из provider name, плана, локальных часов или общего `resetsAt`. Для каждого окна явно различать known, unknown, unsupported, stale и error. Дедлайн сам не подтверждает восстановление: перечитать источник отдельно для каждого окна; rolling windows и time skew не должны вызывать busy loop.

Если модели/поверхности разделяют quota resource, показывать одну scoped observation и не складывать остатки. Manual/auto consume разрешён только для одного явно поддержанного `(account, resource, window/coverage)` scope с общей idempotency/fence. Не требовать одновременных 100% обоих окон и не учитывать один consume дважды. После операции перечитать все окна, на которые provider сообщает влияние. UI, SDK и CLI используют общий scoped DTO/service и одинаково показывают freshness и unsupported/unknown.

Ручной consume: явный account/provider/window confirmation→persist operation и UUID→daemon с exact binding→official adapter RPC→persist typed outcome→fresh read. Повтор сетевой доставки использует тот же idempotencyKey, новая логическая операция — новый key. Не уменьшать баланс и не ставить quota=100 оптимистично. Outcomes reset/alreadyRedeemed/nothingToReset/noCredit и unknown транспортный исход различаются; unknown сначала reconcile, без новой траты. Конкурентный UI/автоматический consume сериализуется по quota account/window с persisted fence.

Auto-reset v1 по умолчанию выключен отдельно для каждого аккаунта. Его можно включить заранее при полной квоте. Расход разрешён только при подтверждённом источником `remainingQuota === 0` для конкретного quota resource/coverage; округлённый процент UI и произвольная ошибка 429 этого не доказывают. Произвольный threshold в v1 не добавляется. Policy хранит account binding+route mode+coverage, enabled и revision; expiry/capability/freshness и известный положительный availableCount перечитываются перед consume. Никаких покупок, paid overage или переключения аккаунта.

Сервер сохраняет durable exhaustion identity/epoch на `(effectiveAccountId, quotaResourceId, coverage/window)`. Повтор наблюдения нуля и рестарт не создают новую epoch. Новая epoch появляется только после наблюдённого восстановления ресурса и нового исчерпания либо смены официального window identity; при неоднозначности — reconcile и отсутствие нового расхода. Manual и auto входят в один ledger: уникальное решение consume на exhaustion epoch/coverage, один provider idempotencyKey, сериализация по ресурсу и CAS проверки актуального binding/policy revision непосредственно перед side effect. Если manual уже сбросил ресурс, auto не тратит второй grant; если auto завершился, старое окно manual confirmation возвращает прежний outcome или fresh read. Неизвестный результат не освобождает fence для второго ключа. Новый наблюдённый credit balance сам по себе не разрешает второй reset того же исчерпания. Eligibility loss/expiry/unknown/noCredit блокирует расход. История показывает причину, policy revision, операцию и typed outcome без секретов; UI не рисует 100% оптимистично.

## 8. Версионирование, API, миграции

- Общие Zod contracts в domain/server-contract/host-daemon-contract/provider-bridge-protocol проверяются на границах; accepted-but-ignored flags запрещены. Versioned team/event/snapshot DTO имеют честную meaning/default semantics.
- Добавлять Drizzle schema и генерировать migrations/snapshots штатно. Не править snapshot JSON вручную. Additive migrations: конфигурация/team binding, requests/lineage/outbox, execution binding, reset operations. Порядок зависит от выбранного ownership; если выбран workflow adapter, plugin DB обновляется своим migration path. При core-owned варианте новая командная схема не требует второго store.
- Legacy projects получают singleAgent target; роли без инструкции — revision 0; existing sessions получают явный unresolved/legacy binding, без догадки по email/каталогу. Не backfill старые tasks текущими prompt texts. LocalStorage прототипа автоматически в IDE не импортировать; отдельный dry-run importer при явной потребности.
- Wire accountBinding/lineage/instructions semantics требуют увеличения `HOST_DAEMON_PROTOCOL_VERSION` в `packages/host-daemon-contract/src/protocol.ts` (прочитанная версия 286; не резервировать следующий номер заранее). Старый daemon не получает новый аккаунтный workload до update/capability handshake. Compatibility tests важнее успешной общей TypeScript сборки.
- UI/SDK/CLI: team CRUD, роли/edges, default target проекта, preview/snapshot history, start/status/inspect/pause/resume/stop/retry, account bindings/status, usage/reset status/consume policy, diagnostics экспорт. Названия команд — proposal до API review, discoverability обновляется вместе с guide/templates/skill references/configuration. Все поверхности вызывают один application service и общую contract table.

## 9. Milestones и зависимости без календарных обещаний

### M0 — закрытый макет и трассируемый scope

Зафиксировать принятые страницы/CHAT-TO-TEAM/ROLE-INSTRUCTIONS/MOTION и актуальный prototype runtime hash; незакрытые визуальные решения не выдавать за backend requirements. Составить map каждого действия в prototype→existing service→contract gap→acceptance case. Зафиксировать graph loops/joins, pause, retry и autorerun semantics либо явно отметить нерешённые случаи. Gate: проверенный макет с внесёнными пожеланиями и списком оставшихся продуктовых решений. Не вводить дополнительный approval flow и не переспрашивать о уже согласованных возможностях; уточнение требуется только если конкретное нерешённое решение блокирует зависимую реализацию.

### M1 — ADR, contracts и миграционный скелет

Провести описанный малый spike трёх вариантов и выбрать ownership/atomicity до закрепления team schema; сохранить один execution core. Описать ID vocabulary, state transitions, idempotency rules, access checks и version compatibility. Добавить schema/validation, generated migrations и migration fixtures. Gate: duplicated delivery/legacy/malformed input/rollback-read совместимость объяснены и проверяемы. Зависимость M0.

### M2a — минимальный explicit account binding

Пронести один явно выбранный current account конкретного host через start/model list/queue/resume с typed binding identity, guard смены binding и SDK/CLI path; wire изменения версионировать. Inherited default больше не скрытая сменная переменная, а явно закреплённый legacy/current profile. Gate: одна роль использует ожидаемый effective account/routeMode после restart, при включённом пуле и inherited proxy, отказывается от mismatched session и не выполняет скрытый fallback. Зависит от M1 и не требует готового account manager на три homes.

### M2b — полный multi-account registry и conformance

Расширить host-local profile registry, selection/model/usage/reset identity и profile CRUD, добавить fake adapters и полный protocol/capability coverage. Сохранить R2 OpenRouter/OpenCode boundaries. Gate: три Codex homes одновременно, host separation, rename/delete/login-change/restart и mismatch без cross-account call. Зависит от M2a; идёт параллельно M3/M4 и не блокирует раннюю вертикаль на одном закреплённом аккаунте. Multi-account UI и выпуск multi-account возможностей ждут этот gate.

### M3 — вертикальный chat→team→одна роль→origin result

Default-team project setting, normal Enter acceptance, snapshot, существующий dispatch выбранного на spike пути, event/status/result back в тот же диалог; Stop scoped request. SDK/CLI работают одновременно с UI. Включить Codex instruction identity/budget/history/restore guards из раздела 5. Gate: одна роль на одном explicit current account отрабатывает сообщение и возвращает проверяемый результат, idempotent double Enter/reconnect, no silent fallback, два параллельных чата изолированы. Зависит от M1+M2a; полный M2b не prerequisite. Это ранний полезный результат и основа критического пути M0→M1→M2a→M3→M4.

### M4 — полный graph execution и recovery

Текущий source checkpoint `767007d5`: внутренний chief→dispatch/yield→D, точный transport settlement/recovery и миграции191/192 проверены; public graph OFF. Следующий unit добавляет managed S, canonical D continuation и review/final input того же chief execution, F и публичный Stop всей заявки. Последующие rework/cycles/fanout/join обязательны до закрытия gate; новых store/executor не вводить. Подробный read-only seam plan сохранён в `team-implementation/m4-auth-checkpoint-evidence/m4-unit2-controller-review-plan.md`.

Team CRUD/role instructions/edge semantics; fanout/join/cycle bounds, exact route ledger, per-task retry/stop, pause/resume, reconcile daemon/plugin/server restart. Graph rendering подписан на persisted events и actual task identity. Gate: success/error/rework, concurrent stop/retry/late callback, no replay of completed inference, output delivery restart-safe. Зависит от M3.

### M5 — полный интерфейс и существующие рабочие панели

Встроить sidebar/resizing, project dialogs, composer queue/schedule/draft/attachments/mode/model overrides, pickers/skills, forms, accounts, teams, activity, errors/approval и browser/files/diff/terminal через текущие services. Реальные approvals/terminal/files не заменять учебной логикой. Настройки export/reset работают только со своей областью. Адаптировать ready-made markup к sanctioned tokens/shared responsive drawer. Motion сохраняет принятую white-hover и task-scoped flow. Gate: UI acceptance с клавиатурой, focus, reduced motion и responsive platform checks. Зависит от соответствующих M2a/M2b–M4 contracts, не требует ждать необязательного reset API.

Явные work packages, которые generic перенос панелей не закрывает:

- F15 Helper: использовать существующий send/context path, а не отдельный скрытый LLM runtime. Пользователь явно выбирает контекст (файлы/diff/ошибка) и отправляет вопрос; UI показывает источник, модель/аккаунт и права. Ответ — сообщение/предложение, изменение файлов выполняется только существующим проверяемым apply/approval путём. Gate: без явной отправки нет inference; недоступный контекст, stale revision, cancel и отказ применения не вызывают скрытых действий или смены провайдера.
- F22 Advisor: подключить существующий opt-in review lifecycle, показать доступность и отдельный результат проверки. Не создавать второго reviewer runtime. Gate: OFF не вызывает review; ON использует явно разрешённый маршрут, не дублирует проверку при reconnect/retry и корректно показывает failed/canceled/unavailable.
- F30 Memory: хранить записи в существующем Memory store; принадлежность команде — явный scope/link/filter по team ID и проекту, не копия БД и не автоматическое превращение текста в rules. ADR закрепляет ownership/sharing и права чтения/изменения. Gate: память двух команд изолирована по выбранному scope, удаление связи не стирает чужую запись, revision конфликт виден, автоматически в prompt без объявленного retrieval не добавляется.
- F36 Search: агрегировать существующие typed project/thread/file/command sources с ограниченным paging, отменой старого поиска и project/host scope. Gate: поздний ответ предыдущего запроса не заменяет новый; чужой scope, deleted/stale результат и offline host обрабатываются явно; навигация открывает реальный объект, SDK/CLI используют те же application commands.

Матрица `delivery-plan.json` связывает каждую F01–F41 с milestone, существующим service, необходимой работой и приёмкой. Общая фраза «весь интерфейс» не заменяет эти work packages.

### M6 — automation, quota и reset

Подключить команды как explicit automation target через существующий scheduler, occurrence idempotency и restart policy. Добавить usage/reset reading и manual consume; auto-reset только с отдельной policy и проверенным адаптером. Два независимых provider-backed окна (5 часов/неделя) показывают собственные remaining/resetsAt/source/freshness; duration/resource/scope/account берутся из источника, unknown/unsupported явны. Результат сброса не требует 100% одновременно в обоих окнах; после операции перечитываются provider-backed значения каждого затронутого окна. UI/SDK/CLI используют общий contract. Diagnostics показывают actual source/freshness/capability. Gate: schedule occurrence не дублируется, reset не тратится при cancel/duplicate/unknown/expired/noCredit; exact binding сохраняется. Зависит от M2b+M4 для multi-account automation/reset; чтение quota одного explicit binding может идти после M2a.

### MW — интеграция подготовленных WEB-подключений с ручным входом

Снять точный diff/источник подготовленной ветки `bb-provider-connections`, проверить текущий target revision и совместить её plugin/provider contracts с выбранными account/session DTO. Интегрировать в разрешённом scope без нового запроса «подключать ли WEB вообще»; это зависимость полного результата, а не неизвестная опция. Сохранить отдельные WEB provider IDs, capabilities и browser/profile/session ownership: не смешивать WEB, native CLI subscriptions и API keys. Manual login открывает официальный provider flow и возвращает подтверждённое auth state; приложение не вводит/хранит пароли для автоматизации, не выдумывает auth по наличию cookie/страницы.

Проверить branch-specific contract tests, fake browser/provider tests и UI ручного входа: unauthenticated/awaiting-user/authenticated/expired/disconnected, cancel/close/restart, DOM drift и timeout, concurrent profiles, точная привязка host/account/session, отсутствие секретов в logs/export, безопасная остановка и отсутствие retry исходного сообщения после сомнительного acceptance. Проверка реальной ручной авторизации требует участия пользователя на соответствующем шаге, но не повторной авторизации всей интеграции. Зависит от M1+M2a contracts; может идти параллельно M3–M6, WEB acceptance закрывается до M7. Password automation остаётся отдельной неподдержанной границей.

### M7 — интеграционная стабилизация и rollout

Выполнить cross-layer acceptance matrix, migration rehearsal, fake-provider fault campaign, graph/UI performance baseline и regression существующего single-agent режима. Далее feature flag→локальная controlled cohort→расширение. Удалять transitional adapters лишь после evidence совместимости и завершения старых active requests. Зависит от M2b и всех включаемых возможностей, включая MW. Integration готовность WEB проверяется отдельно от факта manual login; отсутствие live входа явно указывается и не выдаётся за отказ от scope.

Обязательный packaged gate до выпуска: собрать реальные DMG и DEB существующим pipeline, запустить изолированные artifacts на fresh owned data и обновить populated old-profile fixture. Проверить полный personal profile (тема, настройки, навыки/MCP и bundled plugins без личных секретов), registry/assets, server/daemon protocol handshake и совместимые plugin SDK версии. Зафиксировать provenance source SHA→build→server→daemon→plugins→profile и фактические PID/порты, чтобы старый процесс не отвечал за новую сборку. В packaged приложении выполнить fake-provider chat/team и WEB surface smoke, restart, миграцию и безопасное чтение/откат ledger. Это не требует реальных credentials/inference. Непроверенные платформы, подпись/notarization и живой auth перечисляются отдельно; отсутствие такого прогона блокирует утверждение о готовом установщике.

### M8 — существующая локальная IDE и readiness DMG/DEB/EXE

Статус planned; задача AIDE-20, зависимость M7. Изолированные M7 artifacts/fixtures остаются preflight; M8 — фактическое обновление именно пользовательской установленной IDE. Сначала inventory source/build/server/daemon/plugins/profile/PID/портов и private backup установки, профиля и данных с проверенным rollback. Сохраняются проекты/history/settings/skills/MCP/plugins/connections/secrets; личные секреты не попадают в Git, отчёты или дистрибутив.

Согласованный build штатно обновляет существующую IDE и перезапускает её с сохранением прогресса задач и ledger; actual provenance подтверждает новую версию, не параллельный mock/test server. Сквозной code review всех41 функций покрывает UI, общий server/SDK/CLI service, daemon/provider/auth, DB/migrations и журналы. Functional matrix в обновлённой IDE сочетает UI/SDK/CLI/runtime/fault checks и настоящие настроенные подключения: команды/главный/workers/subagents/result, graph/error/rework, инструкции/права, несколько аккаунтов/OpenCode/OpenRouter/WEB, quota windows/reset/scheduler. External unavailable conditions явно фиксируются как blocked/untested; успех не придумывается.

Подготовить дальнейшие DMG/DEB/EXE: source→build→installed provenance и полный актуальный distributable profile/assets/plugins, platform/build/test matrix, fresh install/populated profile upgrade/restart/rollback. Запустить доступные платформенные проверки штатным pipeline; непроверенные ОС, подпись/notarization и внешние зависимости остаются gaps. Не объявлять три формата/платформы прошедшими без соответствующих прогонов.

Gate: actual updated user IDE + все41 implemented-function review/functional rows с доказательствами, исправлениями и регрессиями + сохранённое восстановление данных + честная platform readiness. Продуктовые confirmations/account/scope/capability/secret/Stop/idempotency guards остаются. Rollback не стирает факт уже выполненного внешнего inference/consume и не разрешает дублирующий расход. M8 не заменяет открытые M2b/M4/M5/M6/MW/M7.

## 10. Проверки реализации, не выполненные в этом исследовании

Unit: normalized instruction revisions/limits/legacy, snapshot immutability, target resolution, edge/join/cycle transitions, attempt fencing, policy intersections, quota eligibility, event projection. Не тестировать тривиальные getters.

Contract: UI/SDK/CLI общая таблица для каждого action; instruction identity применяется при text-only idle-session reconstruction, current-config restore не меняет snapshot, aggregate UTF-16/transport budget проверяется на границах и превышении; provider conformance start/resume/stop/error/quota; daemon protocol old/new compatibility и account binding requiredness; malformed payloads rejected once at boundary. Host-local paths/secret env не возвращаются UI/логам. Snapshot не изменяет runtime permissions даже при враждебном тексте.

DB/migration: настоящий SQLite через `createMigratedConnection()`; no DB mocks. Миграция с old rows→current schema, повтор migration startup, unique request/route/attempt constraints, transaction rollback, claim CAS и targeted query plans. Если выбран workflow adapter, plugin store и core DB fault points тестируются как две независимые commit boundaries. При core-owned варианте проверяются существующие core transaction и queue claim boundaries без искусственного второго store.

Integration: fake bridge/provider: 3 Codex homes на одном host, тот же label на другом host, rename/delete/login-change, model list/usage/reset на exact binding; retries with accepted/unknown/not-accepted turn; offline host, network loss before/after acknowledgement, duplicate/out-of-order terminal events, worker crash between acceptance/dispatch/child attach/settle (и outbox/inbox при выборе adapter), origin deletion, partial fanout failures, simultaneous stop/retry/pause/default-team edits. Repeated start/reconnect не дублирует inference. Реальные auth/inference/consume входят в авторизованную M8 functional matrix на настроенных подключениях; продуктовые подтверждения, ручной sign-in и account/scope guards сохраняются. Fake-provider/fault suite остаётся обязательным.

UI: существующий app runner и Browser Automation IDE, deterministic fake provider/server fixtures; новый и существующий диалог, switch project/default team, сохранить text/attachment при validation, cancel role dialog обе вкладки, focus return/Escape/outside click, keyboard/rail/sidebar drag resize, account/role selection, graph pan/zoom/edge geometry, multiple simultaneous flows, immediate stopping, delayed ACK, stale event, error retry, reload и reduced motion. Проверить sanctioned responsive drawer/deferred content и representative iOS Safari согласно AGENTS. Prototype test pass не считается live IDE pass.

Performance: измерить baseline до изменений и зафиксировать нагрузку fixture; stream token deltas + many tasks/edges + pan/zoom + hidden panels, realtime reconnect catch-up, event cursor pagination, memory/event listener cleanup, scheduler fairness across requests и quota RPC isolation. Не устанавливать вымышленные SLA: gate определяется сравнением с измеренным baseline и согласованной нагрузкой. Batch graph invalidations, selective subscriptions, bounded history/output и virtualization должны сохранять корректность cursor/replay.

Проверки запускать штатно через `pnpm exec turbo run <task> --filter=<actual-package>`, используя actual package names. Сохранять JSON/JUnit/log артефакты и точную команду/exit. Проверять только изменённые зависимости и значимые regressions, расширять при провале/новом риске. До final completion — review diff и unresolved risks; наличие записи workflow check не является независимым доказательством выполнения.

## 11. Наблюдаемость, отладка, включение и откат

Structured events/logs содержат project/thread/team/request/task/execution/attempt, host/profile opaque binding, provider session, queued message/workflow run/call, event cursor, command correlation, state transition/reason, ack/dispatch/settle latency, retry/claim/wait type и protocol/capability versions. Нужен inspector «почему ждёт / какой snapshot / какая попытка / какой аккаунт / есть ли provider ACK», доступный из UI и CLI. Safe export включает redaction, build/protocol/migration provenance, selected flags и bounded history; raw prompt/snapshot/paths/credential env не включаются автоматически.

Метрики: duplicate deliveries suppressed, idempotency conflicts, stale attempts rejected, uncertain dispatches, queue wait by reason, route count/budget exhaustion, orphan child detection, reconciliation outcomes, undeliverable origin notifications, account mismatch, reset unknown/outcome. Alert/debug triggers привязаны к инвариантам (два live attempts, task без lineage, binding mismatch), а не только строкам ошибок.

Отладка воспроизводит trace на fake provider со seed/script и конкретными событиями; uses logs/DB/API/CLI, не память агента. Соблюдать `docs/debugging-and-qa.md`; production connect gate не tail-ить. Readiness report различает prototype checked/source checked/fake integration/live manual. Диагностика не показывает «модель начала работу» до фактического provider admission/ACK.

Rollout flags разделить: account bindings, project team routing, graph execution, scheduler targets, reset read, manual consume, auto-reset, WEB provider connections. Backend admission является authority, UI flag недостаточен. Выключение team routing действует на новые requests; active request продолжает исходный snapshot либо явно останавливается оператором. Kill switch останавливает новое admission/consumption, сохраняет историю/queue claims и предоставляет inspect/stop/reconcile.

Schema changes additive и versioned; до релиза сделать backup и проверить old/new readers. Откат binary/UI не должен интерпретировать непонятный active run как single-agent send или повторно расходовать reset. При несовместимой схеме/протоколе — freeze new admission, drain/stop known runs, восстановление из проверенного checkpoint по согласованной процедуре, а не ручное удаление rows. Не обещать, что down-migration безопасна для уже совершённых provider calls. Rollback сохраняет irreversible external outcomes и operation ledger для reconciliation.

## 12. Неопределённости, которые закрываются перед реализацией

1. Выбор core-owned team domain / workflow adapter / узкого shared primitive по малому spike. Второй SQLite store и cross-DB outbox нужны только если выбранный путь действительно их требует; сравнение закрывает crash matrix и SDK возможности.
2. Окончательный контракт loops/joins, роль orchestrator, pause running execution и typed success/failure conditions.
3. Какие profiles/products реально поддерживают независимые local homes и stable trusted account identity; catalog модели не доказывает account entitlement.
4. Какие версии установленного Codex bridge поддерживают reset read/consume и какие фактические ответы/coverage приходят аккаунту. В исследовании live проверки не было.
5. Полная action inventory проверенного макета и точный diff подготовленной WEB-ветки, чтобы не потерять проектные меню, approval, очередь/отложенную отправку, skills, рабочие панели и разрешённые WEB flows при переносе.
6. Транспорт роли в Codex с честным AGENTS priority, полная instruction identity/restoration, изоляция native history и aggregate instruction budget; source research уже выявило конкретные обязательные guards, не откладывать их за M3.

Эти пункты — research gates с конкретными проверками, не основание объявлять переписывание существующих подсистем или придумывать сроки.
