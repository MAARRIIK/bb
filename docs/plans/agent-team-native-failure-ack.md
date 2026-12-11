# M4.02 — native failure intent и точный ACK branch Stop

Статус этого документа описывает source-контракт. Результаты исполненных проверок хранятся отдельно в thread storage M4.02.

## Причина

При `graph-branch-review` Stop lifecycle сохраняет настоящий `turn/completed:failed` как `heldCompletion`, оставляя поток в `stopping`. Старый DB recognizer требовал `idle|error` и отсутствие held completion. Поэтому сервер не мог получить native-failure proof из собственного реального состояния.

## Распознавание

Допустимы точный held failed completion в `stopping` либо quiescent `idle|error` после доказанного ACK. Проверяются уникальные native start/completion, queued run, provider/session, original/current request, turn, input, owner, branch/scope epochs, waitEpoch, поколения, причина и identity Stop.

Для quiescent recovery требуются persisted proof именно `runtime-ack` и совпадение core `ackedAt` с временем settlement. Неизвестный результат или `runtime-gone` не заменяют этот ACK.

Failure proof нормализует receipt без изменяемого settlement, поэтому одинаков до/после ACK. До освобождения физического completion сервер записывает durable `aggregateFailure:chief-native-failed`, связанный с этим proof.

## Два порядка событий

- ACK раньше failed terminal: проверяется уже записанное точное подтверждение; failure intent сохраняется, собственный held completion потребляется.
- Failed terminal раньше ACK: intent сохраняется, held completion и capacity удерживаются. Только настоящий ACK той же операции разрешает потребление completion.
- `activeTurnRetained`, RPC error, неизвестное окружение, чужой source/owner/request/execution/placement не разрешают потребление.
- Если до failure был записан `runtime-gone`, он считается owed для native failure. Только настоящий ACK той же замороженной операции может усилить известный runtime-gone proof через CAS. Повтор точного runtime-ack не меняет receipt/core.
- Recovery retry использует ту же operation identity, source и aim; обычные завершённые Stop не получают нового retry.

## Граница M4.02: durable quarantine

После matching ACK собственный failed completion очищается, поток получает `error`. ACKed Stop owner и graph capacity сохраняются. Этот отдельный native-failed путь не вызывает обычный branch settlement, отмену business branch, активацию B, materialization или успешный root/final result.

Повтор reconcile не меняет intent/proof, не создаёт native-вызов и не освобождает чужой claim. Дальнейший business failure routing остаётся отдельной задачей полного M4; сохранённое состояние позволяет продолжить её без догадок и потери ACK.

## Обычный Stop

Повтор обычного незавершённого Stop сохраняет operation owner и in-flight sender. Явный root Stop поверх branch-review создаёт нового ordinary owner, поэтому запоздалый branch ACK не может подтвердить или снять root Stop. Legacy owner `null` сохраняет прежнюю совместимость.

## Storage и поверхность

Восстановлены сохранённые schema/migration зависимости 0198/0199 и связанные branch-Stop services/lifecycle/route/sweep пути. Миграционный тест использует реальные populated SQLite и официальный migrator; схема сверяется штатным Drizzle generate.

Новых пользовательских endpoint/SDK/CLI команд и server/daemon wire полей нет. Stop остаётся на общем существующем action path; новые owner/context данные принадлежат server/core и его DB. Public graph rollout и установка IDE этим этапом не выполняются.

## Проверки

- `apps/server/test/teams/agent-team-branch-stop-native-failure.test.ts`: genuine HTTP/native event path, оба порядка ACK/failure, delayed RPC, повтор ACK/reconcile, scope preservation, отказ неподходящих ответов, SQLite backup/reopen и настоящий recovery RPC.
- `packages/db/test/agent-team-controller-fanout.test.ts`: native proof/intent/ACK и negative controls с обязательным положительным состоянием до подмены.
- Существующие branch races/retry/recovery, lifecycle-machine и обычные send/Stop сценарии проверяют совместимость.
- Все проверки выполняются через Turbo на Node 22 с ABI существующего SQLite. Vendor dependencies переиспользуются без установки и пересборки; workspace ссылки ведут в изолированную копию.
