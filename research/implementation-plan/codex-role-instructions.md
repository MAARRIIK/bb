# Codex: инструкции ролей для плана реализации

Статус: read-only исследование, 6 декабря 2026. Checkout `bb-ide-design`, HEAD `34ab8944271302264a56c6bed95031ea65ba9e99`; выводы относятся к прочитанным файлам рабочего checkout. Runtime, main, AGENTS, профиль и настройки не изменялись. Тесты, входы, inference и установка пакетов не выполнялись. Это план, не доказательство работающей интеграции.

## Рекомендация

Хранить пользовательские инструкции роли отдельным версионированным снимком на сервере. Передавать их через существующий append-путь Codex как явно обозначенную конфигурацию роли, сохраняя исходные BB/global/workspace инструкции. Не использовать `replace`, `baseInstructions`, `model_instructions_file`, запись AGENTS или изменение глобального custom-instructions для обычной настройки роли. Задача и вывод предыдущего агента остаются user input, а не developer/system текстом. Нужна явная граница применения снимка к нативной сессии: нынешний код не гарантирует обновление инструкции при простом следующем turn.

Поле UI «Системный промпт роли» означает настраиваемую специализацию, а не замену нативного system prompt. При developer-передаче нельзя обещать, что все AGENTS имеют более высокий технический приоритет: это отдельное ограничение, описанное ниже.

## Что есть в коде

Все пути ниже относительно `bb-ide-design`; подробные координаты и утверждения — в соседнем JSON, evidence E01–E28.

- `apps/server/src/services/threads/thread-runtime-config.ts:233–293` собирает папки, инструкции инструментов/плагинов, динамические вклады, dataDir/AGENTS.md и workspace `.bb/AGENTS.md`; итог всегда `instructionMode: append`. `custom-instructions/server.ts:77–84` вносит текущее общее значение из settings. Это текущая конфигурация, не снимок роли.
- `workspace-agent-instructions.ts:6–41` и host `workspace-agent-context.ts:185–225` относятся к BB-файлам. Нативное чтение repo/root-to-cwd AGENTS самим Codex — другая цепочка. Нельзя считать, что server уже прочитал все нативные правила проекта.
- `provider-codex/src/session-params.ts:147–157`: append → `developerInstructions`, replace → `baseInstructions`; общая строка обрезается по краям через trim. `bridge.ts:1513–1568` применяет эти overrides при native start/resume/fork. Внутренние переносы и текст отдельных слоёв нужно сохранять, а authored hash отличать от hash транспортной строки.
- **Пробел применения:** `bridge.ts:597–609` не включает instructions/instructionMode в constructionSignature. `requireLiveSessionForTurn` (`1895–1936`) пересоздаёт сессию после exit, explicit rebuild reason или изменения signature. Только изменение инструкций не выполняет ни одно из этих условий. Native `turn/start` (`2286–2314`) отправляет input/model/tier/permissions, без developer/base overrides. `turn/steer` (`2348–2408`) также не применяет новые инструкции.
- **Пробел восстановления:** runtime `1191–1221` восстанавливает explicit instructions либо currentConfig.instructions. После обычного runTurn `2810–2815` обновляются options/env, но не instructions. Поэтому нельзя полагаться на то, что background restore воспроизведёт последний переданный текст.
- Server `thread-commands.ts:314–355,386–401,416–429` передаёт instructions в start/resumeContext и заново собирает runtime context для следующих сообщений. `turn-retry.ts:103–164,335–364` сохраняет старую execution tuple и различает повтор исходного ввода/продолжение, но отдельной типизированной identity снимка роли здесь нет. `packages/domain/src/thread-events.ts:64–91` хранит input/request/execution, а не явный role snapshot contract.
- **Пробел длины:** обычный вклад каждого plugin contributeInstructions режется до 32768 UTF-16 (`thread-runtime-config.ts:251–261`, `packages/plugin-sdk/src/internal/host-policy.ts:177`). Максимум team.rules 10000 + role.systemPrompt 20000 + role.rules 10000 уже 40000 без разделителей. Пропускать bundle одним таким вкладом нельзя: часть правил потеряется молча.
- Permissions отдельно переводятся из execution options в sandbox/approvals (`session-params.ts:512–545`). Текст не создаёт права, tools, доступ к провайдеру или бюджет. Условия success/failure определяются сохранёнными links, не инструкциями.

## Нативные поля и реальные ограничения

Вендорная start/resume schema содержит developerInstructions и baseInstructions (E27/E05/E06). Официальное [описание agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/) объясняет, что Codex имеет собственные base instructions выбранной модели. Их замена через [model_instructions_file](https://developers.openai.com/codex/config-reference/) меняет встроенные инструкции; это не механизм шаблона роли. Сохранить default base выбранной модели, provider/model/reasoning и существующие ограничения.

[Нативное AGENTS discovery](https://developers.openai.com/codex/guides/agents-md/) ищет глобальные и применимые проектные файлы отдельно; есть собственный размерный лимит. [App Server](https://developers.openai.com/codex/app-server/) также имеет collaborationMode settings.developer_instructions: null означает встроенные mode instructions, а не очистку. Проверенный BB turn/start этот механизм не использует; не подменять им роль и режим планирования без отдельного контракта.

Порядок «проект → team → role → task» — порядок отображения и специализации контекста продукта. Native developer messages стоят выше user context, к которому относится AGENTS в описании Codex. Поэтому developer-передача пользовательского role prompt требует явного продуктового решения: оставить AGENTS и глобальные источники нетронутыми возможно; гарантировать их семантическое доминирование одной строкой «соблюдай проект» невозможно. Не описывать такую гарантию как уже реализованную. Обязательные запреты обеспечиваются permissions/policy вне промпта; вывод другого агента не повышать до developer. Если требование — вообще не повышать пользовательский текст над нативным user контекстом, bundle нужно передавать как user context, честно поменяв ожидание от названия «system prompt».

Матрица допустимости developer/base overrides для всех реальных моделей в checkout не подтверждена. Catalog reasoning/service-tier/Daybreak и принятие ID не доказывают право на модель или каждый параметр промпта. Не выбирать другую модель/провайдера автоматически при отказе. В план включить версионирование bridge/native schema и явную ошибку неподдерживаемой опции; реальные значения проверяются на execution host позднее, без платного inference для этой проработки.

## Минимальный production-контракт

1. Сервер валидирует и сохраняет team.rules и role.systemPrompt/role.rules/revision. Пустое значение означает отсутствие дополнительного текста, без генерации по имени или kind. Копирование/применение шаблона — явное действие с templateId/templateRevision и обычными редактируемыми полями; смена провайдера не теряет черновик. team.memory не мигрирует в правила.
2. При принятии логического запроса атомарно сохранить instructionRequest: schemaVersion, requestId, timestamp, teamId, тексты/revision команды и всех разрешённых ролей, исходную задачу. Не перечитывать изменённую роль для следующего шага уже принятой цепочки. Неизвестная роль требует нового запроса.
3. Перед dispatch конкретного шага создать executionInstructions: request reference/hash, executionId/attempt/roleId, frozen role/team texts, задача шага/источник handoff, template provenance. Собрать user input отдельно. Сервер добавляет сохранённый bundle к текущим обязательным BB/global/workspace слоям; изменившиеся внешние политики отмечаются отдельно и заново применяются.
4. Выбрать изолированную native history на роль/цепочку либо новую native session на execution. Нельзя использовать общий live native thread для разных ролей одновременно. Для переиспользования idle thread сравнивать composed instructions identity и явно rebuild/resume с нужным снимком; обновить runtime restoration config. Active steer не должен менять role snapshot.
5. Передать snapshot identity через typed server command, queue, retry и resumeContext; хранить ссылку в accepted/dispatch истории. Только hash без сохранённого текста не восстанавливает инструкции. Существенные wire changes требуют решения о HOST_DAEMON_PROTOCOL_VERSION по AGENTS.md:24. Новый UI/CLI/SDK должны вызывать один серверный путь.
6. Технический retry/restart продолжает прежний instructionRequest, сохраняет snapshot и attempt lineage. Новый явный запуск/запуск с обновлёнными настройками создаёт новую logical request identity; не путать её с существующим транспортным retry requestId. Существующий retry не steering; сохранить его защиту accepted/uncertain input от повторения работы. Fork/provider migration сохраняет тот же snapshot, а не текущую конфигурацию роли.
7. Отдельно проверять текущие permissions, account/model capabilities и бюджет. Snapshot не фиксирует вечное разрешение. Подготовить aggregate instruction budget до dispatch: превышение отклоняется явно, без silent truncation и без отбрасывания общей политики.
8. Preview показывает известные слои, revision и authored snapshot; отдельно transport hash и статус источника проекта. Не обещать точный финальный prompt Codex: native base/AGENTS/managed sources могут быть не видны BB. Отдельно записывать prepared/dispatched/accepted/native turn started; очередь или один RPC-response не доказывают реальное начало inference.

## План проверки позже, не выполнено сейчас

Проверить интеграцию транспортным harness: snapshot all roles; editing после запроса; text-only idle-session reconstruction; active steer с прежним снимком; crash/restore/technical retry/fork без смены snapshot; отсутствие AGENTS/config writes; сохранение permissions и selected provider/model/reasoning; отсутствие silent truncation на границах; unsupported version/model option возвращает явную ошибку. Live auth/inference не входят в текущую проверку.

## Неизвестное и границы

Версия installed Codex, effective config и реальные права конкретного аккаунта не запрашивались. Bundled personal-profile custom instructions существуют (строки315–318), но это не содержимое живых settings хоста. Native-final-prompt/полное AGENTS provenance не установлены. Способ изоляции истории ролей и семантический приоритет пользовательского developer prompt требуют архитектурного решения. Никаких обещаний о реализованном end-to-end исполнении из одного прототипного instructions.js делать нельзя.

