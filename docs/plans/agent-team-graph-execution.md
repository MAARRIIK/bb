# M4: graph execution foundations и безопасный следующий vertical

Статус: approved implementation contract после read-only design review, не выполненная реализация. M3 bounded source gate опубликован вd6eb3df; M4 in_progress. Источник уточнений — /tmp/m4-first-unit-contract.md, полный destination design — /tmp/m4-graph-execution-design.md, review — /tmp/m4-graph-design-review.json. Три P1 D0/D1/D2 разрешены на уровне revised contract ниже; их production proof ещё требуется. Public graph execution остаётся unsupported.

## Первый узкий unit: две таблицы, прежний execution core

`graph_scopes`: request/owner IDs и поколения, обязательный уникальный controlThreadId до exposure, frozen graph version/hash, phase/wait/cancel epochs и bounded control-turn count/deadline. Root unique по request/generation. Provisional scope и control binding становятся видимыми только вместе после immediate transaction.

`graph_decisions`: scope, bootstrap/result-edge/review/finalize/retry stable command key, payload/source-result/verifier hashes/IDs, поколения/cancelEpoch, targetTaskId и заранее выделенный targetThreadId, typed pending/reserved/bound/cancelled, узкая capacity reservation dormant/held/released. Unique(scope,key), unique stage targetTaskId и materializing threadId. RoleId не уникальный activation key.

Existing taskId=activationId; parent/depth/task budgets, results/verdict/evidence, managed input membership, execution/queue receipts и null-execution cancellation переиспользуются. Нет второго executor/scheduler или заранее пустых activations/outcomes/control_reports/retry stores. Fork/join membership добавляется следующим отдельным unit по фактической необходимости.

## D0 — capability guard и immutable legacy bytes

Legacy strict parser/serialization остаётся отдельной неизменной веткой; absent mode читается как manual, но не вставляется default/transform/JSON migration. Route/payload hashes старых snapshots сохраняются. Explicit graph-v1 всегда даёт agent_team_graph_unsupported на bind/effective destination/create/send/queue/admission, даже при legacy edges=[] или одном node. Legacy manual с nonempty edges тоже unsupported; manual empty edges прежний. Save/read draft разрешены; exact accepted replay предшествует mutable validation. Никакого silent fallback to manual. Gate: golden bytes/hashes, populated upgrade/reopen и public path matrix реально проверены до снятия любого guard.

## D1 — parked chief не резервирует phantom slot

Разделить origin unsettled admission fence и provider capacity. Manual-v0 query сохраняется. Graph не использует fallback origin/control ID для незавершённого launch. Учитывается лишь persisted held prospective targetThreadId с exact host/generation/epoch; dormant successor и parked chief дают0 slots. Bootstrap атомарно выделяет entry threadId и его claim; creator использует только ID из verified decision через internal transaction seam. Recovery materializes тот же ID, не запускает inference повторно. Actual starting/active/stopping и held claims дедуплицируются по exact thread ID существующим dispatcher Map. Пока chief реально работает, successor dormant; claim передаётся только после authoritative settlement. Parent graph-stage bound=maxConcurrentStages, ограниченный team/owner policy; manual child rules не ослабляются. Gate: real-DB projections entry-held1/control0/dormant0/actual+held same-ID1, затем actual global-hook capacity1 entry→chief review→wait→successor→final без oversubscription.

## D2 — control managed до первого execution

Mandatory control thread регистрируется без initial input/queue/RPC/execution в той же admission transaction на ready frozen environment; scope binding появляется атомарно. Общий transaction-level thread insert/bind, не альтернативный creator. Discriminated getManagedAgentTeamThreadOwner возвращает execution owner либо graph-control scope owner; конфликт их поколений отвергается. Execution lookup не возвращает fake запись; hidden UI не authority.

Все ownership guards покрывают ordinary capture/destination/send/create-source/queue/native actions, fork/source clone, model/account/permission/env/cwd edits, Stop/delete/archive/lifetime и purge. Purge запрещён и в candidate selection, и в atomic deleteBatch predicate до quiescence. Bare control generic dispatch fail-closed без реального exact managed input/execution. Первый review создаёт настоящий execution+queue+membership атомарно. Stop до review использует прежний cancellation receipt execution=null и not-admitted proof; никаких fake initial/yield/ack. Gate: реальные DB/public/native/fork/Stop/purge race проверки до первого review, включая cancelled owner и late callbacks.

## Дополнительные authority/lifecycle/join решения

Reserve/bind принимает scope/decision identity и выводит роль, parent control, prompt, placement/account и поколения из persisted accepted state; caller-supplied trusted flag запрещён. Manual delegation/compiler/self/ancestor guards неизменны. Graph-stage authority и child cap явные; root control task depth0, entry depth1, subagent depth2. Same-role entry разрешён только proof конкретного graph decision.

Actual bootstrap получает отдельную graph_active фазу с nullable rootExecutionId; manual running invariant сохраняется. Graph ready/active исключены из manual root launcher/recovery. Review — typed input с точными result IDs и verification, не исходный user prompt и не terminal root report. Финализация только quiescent: нет unfinished descendants/decisions/uncertain run/unverified member/current control turn. Только terminal exact finalization input создаёт root report; verdict и final report раздельны.

Full join policy: fire атомарно закрывает child branch epochs и создаёт joined target в parent branch. Stop до fire serializes с reservation; после fire child Stop даёт branch_closed conflict без отмены shared target. Для остановки joined execution выбирается parent/join/request scope и выполняется настоящий runtime Stop со settlement; successful pre-fire replay сохраняет прежний receipt. До join unit это контракт, не feature.

## Порядок реализации и проверки

Первый foundations commit не запускает граф. Domain/capability owner делает strict branches+hash fixtures+D0; data/ownership owner — две таблицы/generated migration/DAL/managed owner+D2; server/capacity owner — exact reservation projection, decision authority и graph lifecycle+D1. Один владелец schema/DAL, последовательная передача общих файлов. Следующий отдельный actual fake-native vertical: entry→raw result→chief immutable review→same-TX verdict/decision→wait/settlement→successor→quiescent final report/origin delivery. Затем fanout/join/cycles/nested/isolation отдельно с capability gates.

План checks: настоящий migrated SQLite, populated upgrade/reopen/FK, legacy bytes/hash, typed public guard matrix, preexecution control Stop/purge и capacity projections. Следующий vertical: реальные fake-native queue/events/hooks, capacity1, cut points decision/bind/ACK, replay/reopen/Stop и exactly-one effect. Тесты этого M4 unit ещё не запускались этим документом; schema acceptance, draft и сохранённые edges не являются execution capability. Все41 product scope, M2b sign-in/usage/reset/UI, M5/M6/MW/M7 и legacy suppressed/preclosed repair boundary сохраняются.
