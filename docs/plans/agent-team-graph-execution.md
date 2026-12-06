# M4: один root chief и следующие execution gates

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
