# M4: один root chief и следующие execution gates

## M4.08 — frozen role workspaces

Private `controller-regions-v1` accepts optional `workspacePolicy` version1 with `ownership: "exclusive-workspace"` and exactly one assignment per accepted role, including managed descendants. The chief uses origin; another role selects origin or a ready environment ID. New checkout/worktree creation belongs to the existing environment service before request acceptance, not to an inference turn or a second graph provisioner. Per-role cross-host routing is rejected because the accepted account bindings are pinned to origin host.

Migration0201 adds nullable request `workspace_snapshot`. Acceptance freezes role/environment/host/cwd, worktree and branch/base branch, environment provider/instance and attempt identity plus policy hash. The snapshot is immutable across team edits and restart. Missing/unavailable placement, host removal or identity drift is refused; no replacement host/cwd is guessed. Existing requests migrate with NULL and retain old hashes/contracts. Four older controller compilers reject the new field; no-policy regions retain their historical internal semantics. Public graph remains OFF.

Graph stages and managed descendants reuse their assigned environment through existing thread creation, queue and native commands; instructions confine modification authority to the assigned cwd and do not authorize peer edits or automatic merges. At atomic core admission, overlapping host paths have one writer, even across a policy graph and an ordinary thread. Busy writers use the existing capacity wait with scope workspace; Send now cannot override it. Starting/active/stopping threads and durable graph reservations supply occupancy, including the cold admission interval before a native request exists. Policy owners retain the frozen host/cwd lease after live environment drift or detachment; new execution is refused. Yield/terminal releases occupancy, while Stop ACK alone does not. Lexical host-path containment includes parent/child directories and Windows comparison semantics; this is scheduling ownership, not a new filesystem sandbox or per-file ACL.

Conformance covers shared/independent/nested paths, actual native workspaceContext, managed descendants, current-team edits, unavailable targets, path/branch/worktree/attempt drift and Stop ACK + real server/SQLite reopen before physical terminal. SDK/CLI draft save and translated queue reason use existing surfaces. Full public/installed/live proof and automatic merge policy remain separate gates.

## M4.07 — Stop/restart fault boundaries

Connected source conformance добавляет29 сценариев: Stop во время planning, dormant stage, worker, managed child, REVIEW до/после verify, частичного join, join stage и FINAL; restart до/после Stop ACK, terminal перед ACK, сохранённый claim/verified receipt и request-only acceptance; гонки cold admission и ready deferred submit. Отдельно проверены продолжение admitted FINAL после restart и сохранность единственной origin delivery после второго restart. Используются настоящие HTTP/SQLite/core/production limiter с контролируемыми daemon RPC/events. Это не installed/live provider gate.

При повторном Stop request-only native admission больше не считается одним лишь provisioning: server отправляет owned release при существующей durable native Stop obligation. Source/session/ordinary operation owner по-прежнему проверяются перед отправкой и ACK. ACK без соответствующего terminal не освобождает реально отправленную работу; поздний input/accepted связывается только с исходным request. Сохранённый подтверждённый Stop marker может оставаться как fence после terminal.

Если ready submit отвергнут до native dispatch, controller может завершиться в error. Закрытие отменённого regions scope разрешено только для его current input с original=current request, cancelled queue без turn, отсутствующим native dispatch и execution Stop outcome runtime-ack. Остальные проверки всех executions, queues, requests, held completion и uncertain dispatch сохраняются. Это освобождает исторические claims после окончательно неотправленного submit; error сам по себе такого права не даёт.

Матрица проверяет отсутствие повторных claims/receipts/final/origin delivery после reopen и позднего success; отдельный request остаётся active. Прежние adversarial owner/source/session/retry и runtime-gone contracts сохраняются. Изменены server policy и внутренний DAL guard, формат native wire/schema не менялся. Workspace policy остаётся M4.08, public/integrated и installed/UI acceptance — последующими gates.

## M4.06 — versioned structured regions

Внутренний `controller-regions-v1` исполняет structured fanout/join, вложенные области, success/failure, bounded self-rework и обычные циклы между закрытыми областями. Четыре прежних compiler versions сохраняют прежние contracts; новый compiler выбирается только явно через внутренний graph-chat pin. Public graph остаётся OFF до общих gates M4.

Compiler проверяет исходную topology до первого native запуска: единственный controller, typed producers, явные success/failure, отдельный closing join для каждого fork outcome, отсутствие пересекающихся областей и выхода из открытого join. Неподдержанные циклы внутри/через открытую область, non-self rework и незакрытые forks отвергаются. Разные stage nodes могут использовать одну worker role; identity определяется node/visit/task, а не именем роли. Порядок metadata — binary code-unit order, независимый от locale.

Миграция0200 добавляет nullable `region_state` к существующему scope и допускает новый compiler pin. Старые scopes получают NULL; старые hashes/receipts не переписываются. State хранит branch epochs/current visits, fork instances/selected membership/arrivals, immutable outcome receipts и control anchors. Zod проверяет ссылки и уникальность persisted membership.

Каждый verified outcome атомарно выбирает все matching edges либо записывает исчерпание бюджета без successors. Общий task budget включает настоящих managed descendants. Прямой edge fork→join — немедленный логический arrival, без фиктивной worker task. Join ждёт arrivals только своего fork instance, атомарно закрывает child epochs и создаёт одну stage в parent branch. Поздний Stop закрытого child возвращает `branch_closed`.

Материализация использует прежние task/queue/dispatch/native lifecycle и настоящий global/host limiter. Новый binding остаётся dormant до actual request-issued admission; ready commit выполняется под общим admission lock. Отложенный native launch заново проверяет текущий input, account/environment/native source и region authority. ACK не подменяет actual native terminal; это распространяется и на managed descendants.

Raw reports проверяет тот же chief через exact included membership. Tool возвращает `regionDisposition` с immutable disposition/reason; review не разрешает root report. Единственный explicit final input появляется после закрытия всех выбранных branches/joins и успешного settlement создающих review turns. Stage `managed_results` открывает только exact DAG его verified predecessors, включая оба join arrivals, с dedup и прежней пагинацией. Перед final повторно проверяются все verified receipts, outputs/evidence, actual native source и original request-issued identities. Cancellation/exhaustion закрывают настоящую launch через существующий Stop/settlement путь с failed origin queue, без fabricated final/report.

Conformance: `agent-team-controller-regions.test.ts` в domain и server, populated migration/reference проверки и SQLite reopen/replay. Server tests используют real HTTP/SQLite/core/production limiter с контролируемыми daemon RPC/events. Это source gate, не installed/live provider proof. Полная fault/retry/Stop/restart matrix — M4.07, workspace policy — M4.08, public/integrated acceptance остаётся отдельной.

## Исторические checkpoints

Далее сохранены прежние contracts и результаты ранних subsets. Их capability-rejected ограничения описывают соответствующий старый compiler, а не новый `controller-regions-v1`.

Статус после docs-checkpoint1e7ccd7: M4 in_progress, foundation source в незакоммиченном WIP; публичный граф OFF. Bounded M3 source gate остаётся закрытым вd6eb3df. Актуальная execution semantics — /tmp/m4-chief-semantics-review.md; она supersedes прежний parked-root + отдельная entry-stage той же chief-role из /tmp/m4-first-unit-contract.md. Storage foundations не откатываются. Source checks ниже не являются реализацией controller vertical или приёмкой всех41 функций.

## Один главный, один producer работы

Единственный root chief task/thread получает настоящий первый planning input с frozen execution payload один раз. Chief-node — controller activation/decision/input, не вторая chief stage/task/conversation. До typed graph_start нет worker stage. Graph_start атомарно создаёт одну logical decision/worker target и park/wait disposition настоящего chief input; target dormant до authoritative terminal/idle settlement chief. Только затем existing admission передаёт ему capacity claim. Planning failure/uncertain после committed command блокирует control decision; ни автоматического повторного planning, ни второго worker.

Worker D действительно использует прежние managed_delegate/yield/results/verify для своих S subagents; parent(S)=D, parent(D/F)=root chief. Root graph-control не может generic managed_delegate: и tool allowlist, и execute guard зависят от persisted input purpose, не role name/prompt. Нового scheduler/creator/runtime нет. Manual-v0 и его delegation/permission/compiler guards не меняются.

Worker raw result создаёт один exact-membership review input ТОМУ ЖЕ chief. Stage→controller arrival прикрепляется к этому review; не создаёт chief stage, новый turn поверх уже существующего review или автоматический outgoing dispatch. Accepted exact succeeded/failed result+verdict выбирает stage outcome; rejected — explicit rework (первый subset unsupported), uncertain/retry/Stop не business edge. Success/failure review и final root report — разные факты.

Первый executable subset: один controller C (entryRoleId), typed C→D dispatch, D.success→C, D.failure→F, F.success/failure→C; S — leaf subagent, не graph node. Непроверенные fanout/join/cycle redispatch/nested/isolation остаются capability-rejected. Возврат на C никогда сам не повторяет C→D. Консервативный subset отвергает chief manual-delegation policy и пересечение S-role с top-level stage roles до отдельной task-purpose policy. Это следующий контракт, не уже включённая capability.

## Следующий domain/compiler unit: graph-v2

Текущий graph-v1 — draft foundation с outcome-only edges, execution OFF. Нельзя молча переобозначить literal chief.success→dev в команду или игнорировать trigger. Следующий versioned graph-v2 compiler должен явно различать producer controller-dispatch и result-edge, controller-ref и stage-ref, controller-arrival и новый stage, а также frozen decision provenance. Graph_start не имеет fake chief result/verifier. До сохранения и проверки executable compiled policy она не исполняется.

Legacy strict parser/serialization остаётся самостоятельной неизменной веткой; absent mode читается как manual без default/transform/JSON migration. Старые hashes/requests/intents/results не переписываются. Graph-v1 и будущий graph-v2 пока отвергаются на bind/effective destination/create/send/queue/admission, включая empty legacy edges/one node. Draft save/read и exact accepted replay до mutable lookup сохраняются; manual empty-edges путь прежний. Schema acceptance не включает execution capability.

## Accepted request ceiling отдельно от actual chief permissions

До executable admission требуется persist immutable accepted request permission ceiling и его provenance отдельно от фактических permissions/sandbox chief. Compiler и decisions ссылаются на этот ceiling, frozen role/account/placement/purpose и revision/hash. Нельзя вычислять request ceiling из текущего sandbox chief или заново повышать его при выборе worker. Chief actual permissions проверяются для его собственного planning/review input; worker effective permissions ограничены accepted ceiling и применимыми role/runtime/host policy, а не неявно получены из имени/модели chief. Любое отсутствие ceiling, конфликт snapshot/version или unsupported policy fail-closed до первого inference. Эта graph-only authority не ослабляет прежнюю manual permission/delegation цепочку.

## Foundation storage и D0/D1/D2

Две таблицы graph_scopes/graph_decisions остаются. Scope содержит mandatory unique controlThreadId, frozen graph/version/hash, owner/request generations, wait/cancel epochs и bounded control budget. Decision содержит exact producer/source/command key, payloadHash, generations, stage targetTaskId/preallocated targetThreadId и dormant/held/released claim. Stage activation=existing taskId; controller activation=decision/input identity, без новой chief task. Existing results/verdict/evidence, managed input membership, execution/queue/cancellation receipts переиспользуются; новых activations/control_reports/retry stores нет.

D0: explicit version/capability fail-closed и legacy byte/hash stability, включая graph mode с legacy edges=[]. Новые producer/ref contracts — следующий compiler gate, не включение graph-v1.

D1: eligible bootstrap held target теперь controlThreadId с реальным initial input. Held claim только у действительно eligible C/D/F thread; parked/dormant0, actual+held same-ID дедуплицируется1. Origin unsettled gate не provider slot. После реального chief settlement dormant worker получает claim через существующий dispatcher. Никаких phantom origin/control fallback slots и oversubscription. Graph maxConcurrentStages и accepted request/owner/team budgets явные; manual limits неизменны.

D2: scope/control binding сохраняется до exposure и до первого execution; bare control не ordinary/native target. Managed-owner lookup различает scope owner и real execution, не создаёт fake execution. Capture/send/queue/native/fork/options/env/cwd/Stop/delete/archive и оба purge predicates защищают scope. RootExecutionId, когда есть, — реальный chief execution; worker никогда не подставляется вместо него. Stop до admission использует execution=null/not-admitted proof; admitted работа получает настоящий Stop с settlement. Generation/cancel/closure fences проверяются в TX и после await.

## Следующий настоящий vertical и finalization

Ordinary input→один actual chief planning→typed graph_start→chief terminal/park→D→реальный S→D continuation/result→тот же chief review; failure может дать F, затем review в том же chief. Stable effect key scope/request+cancel epoch/controller activation+edge либо exact verified stage result+edge переживает replay/retry/restart; новый native callId не создаёт второй initial D. Нельзя усыновить manual task под другой parent или дедуплицировать по role/prompt.

Финализация — отдельный input в том же chief conversation после real review settlement и quiescence. Нет unfinished descendants/decisions/uncertain input/unverified member/active control turn. Только terminal exact finalization input создаёт обычный root report/delivery через исправленный M3 путь; root final и owner accepted verdict раздельны. Scope finalizing запрещает новые reservations. Более поздняя оптимизация finalization требует отдельного контракта; фиксированную будущую стоимость turns/tokens/API этот документ не обещает.

Full join policy сохраняется: атомарный fire закрывает child branch epochs и создаёт target в parent branch; child Stop после fire — branch_closed conflict. Parent/join/request Stop admitted target требует реального runtime Stop со settlement. До отдельного join unit это контракт, не feature.

## Проверенный foundation WIP и пределы доказательства

- /tmp/m4-data-full-db-final-tests.json:1090/1090 полный DB пакет; это foundation/legacy/guard proof, не graph execution.
- /tmp/m4-server-ownership-final-tests.json:10/10; team-implementation/m4-mutator-target-r2-tests.json:5/5; /tmp/m4-server-reservation-race-green-tests.json:26/26. Наборы пересекаются; числа не суммировать как уникальное покрытие.
- team-implementation/m4-foundations-integration-build.log:5 build tasks passed. Это не факт успешного controller vertical.

Следующий unit обязан проверить graph-v2 compiler/persisted ceiling и один-chief real fake-native flow на existing queue/events/global capacity1; typed authority, one producer, exact arrival/review correlation, Stop/retry/restart до/после decision/bind/ACK/verdict. Только затем capability gate. Public graph, full fanout/join/cycles/per-role workspaces, M2b/M5/M6/MW/M7 и все41 product acceptances остаются открытыми. Legacy suppressed/preclosed delivery не autoheal; genuine Stop нельзя обходить ради redelivery.

## M4.09 — activity and shared policy

The owner-only SDK/CLI activity read projects request→task→execution attempt→managed input→exact queued native request/turn/dispatch identities with stable bounded keyset pagination. It is read-only and carries no prompts, outputs, account material or raw errors. Role configuration is not an agent identity; providerRunId is the accepted native turn ID scoped by provider/session/thread, never the role ID. Branch membership/epoch and generation comparison remain separate from admission authority. Stop ACK can coexist with runtime stopping; the projection retains that physical wait. Raw terminal and verification verdict remain separate.

Core runtime supplies optional experimental_teamContext to existing plugin configure/instruction providers. Advisor is off without saved choice and managed tools require per-thread opt-in; a stale hidden-thread tool rechecks the switch before transcript/reviewer work. Explicit manual review remains available. Team memory links to the current project store with explicit global lookup, retaining existing version conflict enforcement. No extra memory store/reviewer runtime or public graph execution is introduced. Installed activity UI remains M5.

Activity cursors bind request ID and generation: a foreign request cursor is400, a changed generation is409 and requires restarting pagination. Per-page native/dispatch/decision lookups are joined into the bounded read rather than issuing per-row queries. The flat team context is frozen; core plugin CLI resolution supplies it from persisted ownership, binds the project and ignores caller policy. Managed memory CLI read defaults are project, explicit global/all remain available. Advisor gates refresh managed ownership independently of visibility and persist the managed marker in the existing briefing ledger.

The bounded activity read batches native source identity aggregation and decision lookups; it has no correlated events query or per-row SELECT loop. Query-plan guards remain enabled. Final evidence requires suite-level success, not only passing assertion counts.
