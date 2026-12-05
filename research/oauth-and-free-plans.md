# OAuth и бесплатные планы для AI IDE

Дата исследования и доступа ко всем источникам: **2026-12-05**. Явная дата редакции большинства страниц не указана; дата доступа не является датой публикации. Даты сообщений форума приведены отдельно. Это документальное исследование, без входа в аккаунты, проверки entitlement живым запросом, запуска моделей, установки пакетов или изменения настроек. Прочитаны исходники и публичная документация. Код репозитория не изменялся этим исследованием.

## Вывод для решения

- Собственный OAuth-клиент возможен там, где провайдер публикует соответствующий сервисный контракт. Сейчас наиболее конкретный пример — OpenAI Sign in with ChatGPT для OSS/local apps; это условный preview-маршрут, а не доступность любой модели всем пользователям.
- **Claude Free не включает Claude Code или бесплатную агентную работу в нашей IDE.** Бесплатный веб-чат и API — разные продукты. Собственный Claude.ai OAuth в сторонней IDE запрещён опубликованными правилами.
- **Kimi Free не даёт подтверждённого Code entitlement.** Есть ограниченный региональный API trial. Он не превращает бесплатный веб-аккаунт в подписку Code.
- Сохранить официальные CLI/ACP/app-server как основной или запасной маршрут. API adapters развивать отдельно, с явным источником оплаты и прав. Собственный HTTP OAuth для Kimi/Qwen пока не объявлять официально поддержанным.
- Подписочная квота, token usage, каталог моделей и факт входа — четыре разные сущности. Не получать процент остатка из токенов.

Вердикты: **поддерживается** — опубликован путь при перечисленных условиях; **есть ограничения** — путь есть, но с существенными условиями; **не подтверждено** — найденной первичной информации недостаточно; **не доступно в free** — соответствующее бесплатное право отсутствует. Запрет direct OAuth указан явно в ограничениях, даже если общий статус варианта — «есть ограничения».

## 1. Три разных интеграции

| Вариант | Кто выполняет auth и inference | Что это доказывает |
|---|---|---|
| Wrapper официального CLI / ACP / app-server | Неизменённый официальный процесс, пользователь входит его штатным способом | Разрешение запускать этот процесс через опубликованный интерфейс; не право забрать его токен |
| Официальный Agent SDK / SDK-процесс | Официальный SDK управляет harness и инструментами, иногда запускает CLI | Отдельный контракт SDK, способ оплаты и условия авторизации; не автоматическое разрешение на подписочный OAuth |
| Наш HTTP OAuth/API adapter | IDE регистрируется как клиент, сама получает и обновляет токены, вызывает inference API | Нужен опубликованный контракт именно стороннего клиента и права на ресурс; OAuth identity недостаточно |

OAuth для подключения MCP-сервера не является OAuth-доступом к модели. Например, опубликованные Antigravity MCP callback/PKCE относятся к авторизации инструментов, а не к переносу модельной подписки.

## 2. Матрица маршрутов

| Провайдер / маршрут | Вердикт | Основание и границы |
|---|---|---|
| Codex через официальный app-server | поддерживается | Официально описано встраивание в свой продукт, managed browser/device login, история и approvals [O7] |
| OpenAI собственный OAuth → Responses API | есть ограничения | OSS/local apps; динамическая регистрация, согласие и нужные scopes. Для paid/remotely hosted apps — interest form; нельзя считать одобрение полученным [O1–O6] |
| Claude Code: wrapper неизменённого CLI | есть ограничения | Раздел об использовании Claude Code в чужих продуктах: Commercial Terms, неизменённый бинарник, сохранение его auth methods, каждый пользователь со своими credentials; нельзя посредничать/перепродавать usage [C1] |
| Claude Agent SDK / управляемый им процесс | есть ограничения | Для создаваемых продуктов Anthropic направляет на API key / supported cloud. Наличие SDK не разрешает собственный Claude.ai login [C1, C5] |
| Claude.ai OAuth → наш HTTP inference adapter | есть ограничения | **Опубликованный запрет для сторонних приложений**; не реализовывать без отдельного соглашения [C1] |
| Claude API с собственным ключом пользователя | поддерживается | Отдельный Console/API маршрут с биллингом, не квота Free chat [C4, C7] |
| Kimi CLI → ACP | поддерживается | IDE запускает `kimi acp`, официальный процесс использует свой login state [K4, K11] |
| Kimi официальный TypeScript SDK/OAuth toolkit | есть ограничения | MIT-исходники и auth facade опубликованы; это доказательство реализации SDK, не разрешение произвольному продукту копировать client identity [KS1, KS5, KS6, K2] |
| Kimi собственный OAuth → HTTP API | не подтверждено | Device flow в официальном коде есть, но публичный onboarding/регистрация нашего OAuth client и сервисные scopes/audience для этого случая не найдены [KS1, KS6] |
| Kimi Code API key → interactive coding tools | есть ограничения | Официальная инструкция для OpenCode и правила third-party interactive use; это подтверждённая альтернатива CLI при наличии Code membership. Enterprise/commercial service integration отправлена в Open Platform [K2, K3] |
| Kimi Open Platform API key | поддерживается | Публичный developer API, отдельные регион, ключ и баланс [K7, K8] |
| Qwen Code CLI / ACP / официальный daemon | есть ограничения | Qwen OAuth сейчас требует Plus/Pro; legacy free allowance прекращён 2026-04-15 [Q1, Q2] |
| Qwen собственный OAuth client | не подтверждено | Код subscription device/refresh/revoke опубликован, собственная регистрация сторонней IDE и перенос subscription API rights не подтверждены [QS1, Q2] |
| Gemini CLI Google login | есть ограничения | Официальный CLI с Code Assist quota; это не public Gemini API entitlement [G1, G2] |
| Gemini API с нашим Google OAuth client | есть ограничения | Документирован собственный Desktop app client, consent и Cloud project; квоты/биллинг API, не перенос Antigravity/Google AI subscription [G3, G4] |
| Antigravity официальный CLI/ACP/SDK runtime | есть ограничения | Текущие §6 разрешают неизменённый harness через supported interfaces. Модели третьих сторон в ACP дополнительно ограничены перечнем редакторов [A1, A2, A6] |
| Antigravity OAuth вне официального runtime | есть ограничения | **Прямо запрещено §6**; нельзя делать raw model proxy или внешний agent loop на извлечённых токенах [A1, A7] |

### OpenAI: что именно опубликовано

[O1], Introduction, краткая цитата: “These docs explain ChatGPT plan usage for open-source and locally hosted apps.” Дата редакции не указана.

[O2]: authorization code + PKCE, свежие state/nonce; первый вход через `dynamic_agent_client`, затем выданный account/workspace-bound `client_id`. Нужен стабильный `ext_agent_host_id`. Loopback `127.0.0.1`, постоянный path, порт может меняться; не подменять host на localhost. Secret не нужен. Scopes: `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`; resource — `https://api.openai.com/v1`. Проверять подпись/issuer/audience/nonce ID token и отдельно granted plan scope.

[O3–O5]: access token audience — API; срок 1 час, rotating refresh — 30 дней. Refresh сериализуется; revoke через endpoint из OIDC discovery. Модели получать с тем же аккаунтом; inference — публичный Responses API. Не использовать ChatGPT backend-api для нового adapter.

[O6, O8]: preview требует stream=true/store=false, историю передавать клиентом; ряд инструментов/полей, hosted computer use и transcription недоступны. App-server catalog может быть bundled; успешный turn проверяет доступ только к выбранной модели в этом запросе. При env-token конфигурации после refresh нужен restart app-server и resume. Мы этого не запускали.

### Claude: граница auth

[C1], раздел об авторизации и использовании credentials: сторонним разработчикам запрещено предлагать вход Claude.ai в собственном приложении. Дата редакции не указана. Упоминание Free в перечне OAuth credentials и License на этой странице **не означает включённый Code доступ**. Это сверено с двумя текущими страницами: [C2], Authenticate, прямо исключает Free из Code access; [C3], сравнительная таблица Claude Code, показывает No для Free и Yes для платных планов. Таким образом, legal перечисляет классы аккаунтов, а страницы прав явно определяют entitlement. Публичного исключения limited availability для обычного Free аккаунта в прочитанных страницах не найдено. BYOK/Console/cloud позволяет отдельный оплачиваемый маршрут, не бесплатную подписочную квоту.

[C5] описывает browser login, refresh, logout, profiles и отдельный Console keyless login. Для нашего direct third-party client не найден публичный разрешённый контракт регистрации с PKCE/device, callback, scope/audience и revoke; не восполняем его reverse engineering бинарника. Console OAuth внутри официального CLI также не означает бесплатность API. `setup-token` предназначен официальному CLI/скриптам с платным entitlement, не выдаёт права нашему HTTP-клиенту.

### Kimi и Qwen: код flow не равен сервисному разрешению

Kimi [KS1, KS6, KS7]: официальный device authorization и polling token endpoint на auth.kimi.com либо auth.kimi.ai, refresh grant. Device flow не требует loopback callback. В рассмотренном Code flow нет authorization-code+PKCE и запроса scope/audience; scope читается из ответа. Публичный контракт регистрации собственного client_id не найден. Logout в [KS4] удаляет локальное состояние под lock; сетевое revoke в этой функции отсутствует, поэтому не обещать отзыв на сервере.

Qwen [QS1]: текущий subscription flow на auth.qwen.ai содержит device/code, token, refresh, revoke и userinfo; scopes `model:invoke profile:read`. Это официальный CLI client. Отдельный сторонний client onboarding, audience и гарантированный direct model API для него не подтверждены. Старый legacy OAuth нельзя использовать как доказательство нынешних прав.

Gemini [GS1]: открытый код CLI показывает loopback, offline refresh, scopes cloud-platform и userinfo; PKCE присутствует в отдельной ветке user-code flow. Не утверждаем PKCE для каждой CLI ветки. Публичные native-app OAuth правила [G4] и Gemini API guide [G3] дают отдельный путь с **собственной** регистрацией. Открытые константы официального клиента не следует копировать.

## 3. Claude Free и бесплатные варианты

| Возможность | Вердикт | Проверено / ограничения |
|---|---|---|
| Free web/desktop/mobile chat | есть ограничения | Бесплатный consumer chat с квотами; web search, files/run code, Artifacts и connectors внутри продукта не означают API tool loop в IDE [C3] |
| Claude Code на Free account | не доступно в free | [C2] прямо исключает Free; paid subscription либо Console/cloud credentials |
| Agent coding/tool use в IDE за счёт Free chat | не доступно в free | Нет Code entitlement, собственный subscription OAuth запрещён [C1, C2] |
| Постоянный бесплатный Anthropic API / signup credits | не доступно в free | Текущий canonical pricing [C4]: нет free tier/self-serve trial и автоматических free credits; минимальная покупка $5 |
| Специально выданный API grant | есть ограничения | AI for Science — отбор, отдельный API grant; не право каждого Free account [C6] |

Поисковый индекс одновременно отдавал старые фрагменты pricing с обещанием тестовых кредитов. Прочитанная 2026-12-05 canonical Markdown-страница говорит обратное. Старое обещание не использовано. У части платных планов есть отдельные API credits [C3, C7]; это не Claude Free и не универсальная бесплатная квота. Проверка конкретного баланса/выданного гранта не проводилась.

## 4. Kimi Free, региональные и legacy планы

| Возможность | Вердикт | Проверено / ограничения |
|---|---|---|
| Consumer web / Work без подписки | есть ограничения | Бесплатные consumer возможности и trial credits описаны [K12]; точный универсальный объём Free web credits не подтверждён, не переносить в Code |
| Официальные Code модели с обычным Free account | не доступно в free | Code включён с подпиской; бесплатный вход сам по себе прав не даёт [K1] |
| Go → Code | не доступно в free | Go не имеет coding quota; это также пример того, что даже платный web plan не всегда даёт Code [K1] |
| Новые Plus+ / legacy | есть ограничения | [K1]: новые Plus+, legacy Andante+; K3/K3.1 — новые Plus+ либо legacy Moderato+, расширенный контекст — Pro+/Allegretto+. [K9] отдельно говорит legacy international Moderato+; Andante не обещаем международным аккаунтам |
| Mainland API trial | есть ограничения | English [K5]: новый mainland China mobile account, RMB 15, 3 месяца. Chinese [K6] добавляет real-name verification и исключает Kimi K3 |
| Международный API free inference | не подтверждено | Региональные ключи/балансы независимы [K7]. Mainland voucher не доказывает международный trial или бесплатный Code |

У новых Code plans — rolling 5-hour window и месячный общий пул, без weekly cap; у legacy — также weekly [K1, K9]. Точное состояние берётся из аккаунта/консоли, не по названию модели.

Code key и Open Platform key не взаимозаменяемы [K7]. FAQ Code указывает coding endpoints отдельно от Moonshot developer endpoints. Бесплатный ваучер покрывает только разрешённые модели и срок; не обещаем K3 или бессрочные агентные задачи. При нулевом балансе после исчерпания voucher запросы блокируются [K5, K6]. Точный вывод ошибки может различаться по API [K7, K8].

## 5. Usage discovery: данные провайдера и наш reader

| Маршрут | Официальный источник | Поля и достоверность | Состояние нашей IDE / вывод |
|---|---|---|---|
| Codex managed app-server | [O7] account/read, account/rateLimits/read и updated notifications | account/plan; usedPercent, windowDurationMins, resetsAt, несколько limits; schema допускает отсутствие данных | Можно использовать официальный RPC. Не считать, что те же данные автоматически доступны новому SIWC direct adapter |
| OpenAI SIWC direct | [O4] Settings → Usage; account model catalog [O5] | Настройки доступов/лимитов в ChatGPT. Отдельный публичный quota-percent HTTP endpoint в прочитанном SIWC контракте не найден | Не переносить private usage API из Codex credentials. Token usage не плановый остаток |
| Claude официальный SDK/CLI | Наш initialization probe и maintenance получают account/experimental SDK usage; [C5] описывает account/status | Это собственный CLI/SDK, API помечен experimental. Стабильный standalone subscription quota API для нашей IDE не подтверждён | Существующий reader — не основание объявлять новый direct OAuth supported |
| Kimi CLI/ACP | [K10] /usage; [K1, K9] Code Console с remaining/reset | Официальный пользовательский вывод; гарантированный JSON quota CLI/ACP method не найден. [K11] не даёт quota API | Сейчас readUsage supported:false, readAccount null |
| Kimi official SDK/source | [KS2, KS3, KS5] | /coding/v1/usages: usages.limit_5h, limit_7d, limit_month_total, limit_month_code; used_ratio/reset_time → SDK usedRatio/resetAt. /me: user_id, user_level_name, region и др. | Источник клиентского кода найден; публичные third-party API permissions и совместимость штатной версии IDE не подтверждены. Не читать CLI token для вызова endpoint |
| Kimi Open Platform | [K8] GET /v1/users/me/balance, API key | available_balance/voucher_balance/cash_balance, USD на international endpoint. Не Code weekly/monthly windows; не источник identity | Допустимый кандидат отдельного API adapter; текущий Code usage reader этим не подменять |
| Qwen CLI/ACP | [QS2, QS3] | Ошибка 402 insufficient_quota содержит member_type/reset_at; ACP helper умеет помещать quota в _meta ответа/ошибки. Полный quota percent/remaining контракт этим не доказан | Сейчас supported:false/readAccount null. Error/reset при фактической выдаче можно трактовать как событие, не придумывать окно и процент |
| Qwen auth/source | [QS1] userinfo | sub/name/email относятся к identity; не дают остаток подписки. /stats token statistics не доказательство remaining quota | Публичный универсальный quota endpoint для собственного клиента не подтверждён |
| Gemini CLI | [GS2] официальный /stats implementation; [G2] опубликованные лимиты | Клиент refreshUserQuota; quotas, pooledRemaining/pooledLimit/pooledResetTime и cached account/tier | Источник внутри клиента существует. Shipped Gemini subscription reader в IDE не найден; публичный стабильный JSON/ACP quota контракт не установлен |
| Gemini API | [G3] OAuth и API project | Отдельные API quotas/billing; OAuth identity не переносит Code Assist/Antigravity quota | Нужен собственный API quota контракт; не использовать данные другого продукта |
| Antigravity | [A3] /usage (/quota) TUI | Официальная панель model quota; опубликованного стабильного quota JSON/ACP метода не найдено | Сейчас supported:false/readAccount null. Нельзя копировать токен ради private backend |

Уточнение Antigravity по датам: ответ на официальном форуме **2026-11-23** [A4] говорит об отсутствии public quota API/ACP метода и отвергает тогдашний print-wrapper. Текущие §6 [A1] уже разрешают supported wrappers/headless. Вопрос **2026-12-02** [A5] про `agy -p /usage --output-format json` после пересмотра terms в прочитанной теме остаётся без ответа. Старый запрет wrapper не переносим на текущие terms; но и команду из пользовательского вопроса не выдаём за документированный JSON quota API. Прямые токены вне runtime остаются запрещены.

Наличие полей в текущей upstream main не означает их наличие в версии CLI, закреплённой IDE. До реализации нужна сверка версии и публичного интерфейса. Здесь не выполнялись CLI-команды провайдеров или auth probes.

## 6. Сопоставление с нашей архитектурой

Снимок HEAD читаемой ветки: `34ab8944271302264a56c6bed95031ea65ba9e99`. Чтение рабочего дерева; оно совместно используется другими исполнителями, поэтому это не заявление об отсутствии их незакоммиченных изменений.

- [Provider Bridge](../bb-ide-design/docs/provider-bridge-protocol.md) уже отделяет runtime timeline от dialect bridge. Transport — JSON-RPC, он не требует, чтобы inference обязательно делал CLI: отдельный HTTP adapter возможен внутри bridge без смены всей runtime архитектуры.
- [Provider declaration](../bb-ide-design/docs/provider-plugin-api.md): model/list cache по host/workspace, provider/health, provider/usage и sessionRestore capability. Нет общего опубликованного auth lifecycle уровня провайдеров; login hints сейчас в основном командные. Direct flow потребует отдельного host-owned auth lifecycle, а не косметической замены login button.
- [ACP maintenance](../bb-ide-design/packages/provider-bridge-acp/src/bridge/subscription-maintenance.ts:32): Kimi/Qwen/Antigravity используют readAccount=null и readUsage=supported:false. Общие UI/RPC схемы usage уже есть в [maintenance schema](../bb-ide-design/packages/provider-bridge-protocol/src/provider-maintenance.ts). Отсутствие reader не доказывает отсутствие API у поставщика.
- [ACP host](../bb-ide-design/plugins/provider-acp/src/host.ts) использует общий ACP bridge; [profiles](../bb-ide-design/plugins/provider-acp/src/subscription-profiles.ts) задают CLI запуска и входа.
- [Claude SDK session](../bb-ide-design/plugins/provider-claude-code/src/bridge/sdk-session.ts:229) использует официальный query/process, resume и interrupt. Это harness adapter; новый HTTP API adapter должен сам выполнять agent loop и tool approvals.
- [PI API providers](../bb-ide-design/plugins/provider-pi/src/api-providers.ts) уже выделяют Gemini/Moonshot API-key route. Это отдельная тарификация.
- [Codex auth source](../bb-ide-design/plugins/provider-codex/src/ai/codex-auth.ts) читает официальный auth file, а [host](../bb-ide-design/plugins/provider-codex/src/host.ts) использует его для вспомогательных AI функций. Новый SIWC grant нельзя строить на копировании такого login state: нужна отдельная регистрация/credential record.
- [Secret storage](../bb-ide-design/packages/secret-storage/src/secret-file.ts) уже умеет atomic rename и mode 0600. Это полезный примитив, но не полноценный account store/Keychain и не разрешение собирать подписочные credentials.

## 7. Рекомендация без реализации

1. **Оставить CLI/ACP/app-server.** Вход завершает официальный процесс. Для Claude wrapper соблюдать условия [C1]; для SDK-продукта использовать отдельный разрешённый API billing route. Для Antigravity сохранять весь официальный harness, не превращать его в raw model proxy.
2. **Добавлять отдельные адаптеры по доказанному контракту.** Приоритет исследования реализации — SIWC local/OSS с проверкой eligibility/scopes, затем Gemini API OAuth и обычные API-key adapters Anthropic/Moonshot. Для Kimi Code interactive API key есть подтверждённый путь; применимость к коммерческой поставке IDE отделить от личного использования. Direct Kimi/Qwen OAuth оставить «не подтверждено» до официального client onboarding.
3. **Модели и права хранить раздельно.** Catalog имеет provenance, account/workspace/region и fetchedAt. После смены аккаунта инвалидировать catalog. Не начинать проверочный inference без отдельного разрешения: в этом исследовании запросов не было. Отсутствие quota data показывать как неизвестность, а не 0%/100%.
4. **Cancel/resume.** CLI использует родные interrupt/session restore. HTTP streaming abort останавливает наш приём; не гарантирует отмену серверной работы или оплаты. Persist history/tool-call IDs и terminal state; не повторять побочные эффекты после reconnect. Для stateless Responses SIWC — явная история, ограничения [O6]; capability sessionRestore объявлять только после собственной реализации и проверки.
5. **Аккаунты.** Account+workspace+region+route образуют отдельную запись, с ней связаны client_id, scopes, model cache и usage. Проверить identity до переключения; serialize refresh; сохранить стабильный host ID. Не объединять Code/Open Platform ключи, регионы и подписки, не переключать аккаунты ради обхода лимитов.
6. **Хранение.** Host daemon владеет секретами; предпочтительно OS credential store. Файловый fallback — отдельный каталог 0700, файлы 0600 и atomic update всего token set. UI получает только opaque account id/status. Не передавать токены в renderer/localStorage, URL, логи, analytics, argv или source control. Logout различает локальное удаление и подтверждённый server revoke; при отсутствии revoke контракта не обещать его.
7. **Usage.** Разрешать reader только для конкретного маршрута и доказанного интерфейса; сохранять источник, единицы, window/reset и timestamp. Kimi balance API — деньги API, а не подписочные проценты. Kimi SDK quota — кандидат после подтверждения условий/версии. Qwen sparse errors — только фактически полученные значения. Antigravity/Gemini CLI — официальная панель до появления поддержанного machine interface. Ничего не вычислять из token counts как «остаток тарифа».

## 8. Что осталось неподтверждённым

Ни один аккаунт не проверялся живым входом или inference; не проверены реальная доступность scopes, модели, остаток, промоакции, quota headers, регион и конкретная версия установленного CLI. Не получены approvals на paid/hosted SIWC. Не найдено публичного onboarding произвольного Kimi/Qwen OAuth client. Не найдено разрешённого direct Antigravity token route. Kimi upstream SDK endpoints рассматриваются только как доказательство реализации официального клиента. Исследование не включает gateway, подписки или обход auth.

## Источники

Каждый URL ниже прочитан 2026-12-05. Для страниц без явной даты редакции стоит «не указана». GitHub ссылки закреплены commit SHA; это идентификатор снимка, не дата публикации. Фрагменты поисковой выдачи со старыми обещаниями не служат основанием verdict.

- **[O1]** [OpenAI: ChatGPT plan usage — Introduction](https://developers.openai.com/siwc/token-sharing-open-source) — дата документа: не указана; доступ: 2026-12-05.
- **[O2]** [OpenAI: Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in) — дата документа: не указана; доступ: 2026-12-05.
- **[O3]** [OpenAI: Token reference](https://developers.openai.com/siwc/token-sharing-open-source/token-reference) — дата документа: не указана; доступ: 2026-12-05.
- **[O4]** [OpenAI: Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions) — дата документа: не указана; доступ: 2026-12-05.
- **[O5]** [OpenAI: Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference) — дата документа: не указана; доступ: 2026-12-05.
- **[O6]** [OpenAI: Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) — дата документа: не указана; доступ: 2026-12-05.
- **[O7]** [OpenAI: Codex App Server — Authentication / Rate limits](https://learn.chatgpt.com/docs/app-server) — дата документа: не указана; доступ: 2026-12-05.
- **[O8]** [OpenAI: SIWC Codex app-server](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server) — дата документа: не указана; доступ: 2026-12-05.
- **[C1]** [Anthropic: Legal — credential use / offering Code in products](https://code.claude.com/docs/en/legal-and-compliance) — дата документа: не указана; доступ: 2026-12-05.
- **[C2]** [Anthropic: Advanced setup — Authenticate](https://code.claude.com/docs/en/setup#authenticate) — дата документа: не указана; доступ: 2026-12-05.
- **[C3]** [Anthropic: Pricing](https://claude.com/pricing) — дата документа: не указана; доступ: 2026-12-05.
- **[C4]** [Anthropic: API pricing — Free tiers or trials](https://platform.claude.com/docs/en/about-claude/pricing.md) — дата документа: не указана; доступ: 2026-12-05.
- **[C5]** [Anthropic: Authentication](https://code.claude.com/docs/en/authentication) — дата документа: не указана; доступ: 2026-12-05.
- **[C6]** [Anthropic: AI for Science](https://support.claude.com/en/articles/11199177-anthropic-s-ai-for-science-program) — дата документа: 2026-03-16 (дата статьи в извлечённой странице); доступ: 2026-12-05.
- **[C7]** [Anthropic: Claude / Console independent accounts](https://support.claude.com/en/articles/8987223-can-i-have-a-claude-account-and-a-console-account) — дата документа: не указана; доступ: 2026-12-05.
- **[K1]** [Kimi: Membership Benefits](https://www.kimi.com/code/docs/en/kimi-code/membership.html) — дата документа: не указана; доступ: 2026-12-05.
- **[K2]** [Kimi: Code Community Guidelines — Scope of Use](https://www.kimi.com/code/docs/en/kimi-code/community-guidelines.html) — дата документа: не указана; доступ: 2026-12-05.
- **[K3]** [Kimi: OpenCode integration](https://www.kimi.com/code/docs/en/third-party-tools/opencode.html) — дата документа: не указана; доступ: 2026-12-05.
- **[K4]** [Kimi: CLI in IDEs](https://www.kimi.com/code/docs/en/kimi-code-cli/guides/ides.html) — дата документа: не указана; доступ: 2026-12-05.
- **[K5]** [Kimi: API Free Trial (English)](https://www.kimi.com/en/help/kimi-api/api-free-trial) — дата документа: не указана; доступ: 2026-12-05.
- **[K6]** [Kimi: API Free Trial (Chinese)](https://www.kimi.com/help/kimi-api/api-free-trial) — дата документа: не указана; доступ: 2026-12-05.
- **[K7]** [Kimi: API troubleshooting / regional separation](https://www.kimi.ai/help/kimi-api/api-troubleshooting) — дата документа: не указана; доступ: 2026-12-05.
- **[K8]** [Kimi: Check Balance API](https://platform.kimi.ai/docs/api/balance) — дата документа: не указана; доступ: 2026-12-05.
- **[K9]** [Kimi: Credit update and usage rules](https://www.kimi.ai/help/membership/update-rules) — дата документа: не указана; доступ: 2026-12-05.
- **[K10]** [Kimi: Slash Commands — /usage](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/slash-commands.html) — дата документа: не указана; доступ: 2026-12-05.
- **[K11]** [Kimi: ACP reference](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp.html) — дата документа: не указана; доступ: 2026-12-05.
- **[K12]** [Kimi Work: free consumer access](https://www.kimi.ai/resources/kimi-work-introduction) — дата документа: не указана; доступ: 2026-12-05.
- **[Q1]** [Qwen Code: Terms / end of legacy free OAuth](https://qwenlm.github.io/qwen-code-docs/en/users/support/tos-privacy/) — дата документа: не указана; доступ: 2026-12-05.
- **[Q2]** [Qwen Code: Authentication](https://qwenlm.github.io/qwen-code-docs/en/users/configuration/auth/) — дата документа: не указана; доступ: 2026-12-05.
- **[G1]** [Gemini CLI: Authentication](https://geminicli.com/docs/get-started/authentication/) — дата документа: не указана; доступ: 2026-12-05.
- **[G2]** [Gemini CLI: Quotas and pricing](https://geminicli.com/docs/resources/quota-and-pricing/) — дата документа: не указана; доступ: 2026-12-05.
- **[G3]** [Gemini API: OAuth quickstart](https://aistudio.google.com/docs/oauth) — дата документа: не указана; доступ: 2026-12-05.
- **[G4]** [Google: Desktop OAuth / PKCE / refresh / revoke](https://developers.google.com/identity/protocols/oauth2/native-app) — дата документа: не указана; доступ: 2026-12-05.
- **[A1]** [Antigravity: Additional Terms §6](https://antigravity.google/terms/) — дата документа: не указана; доступ: 2026-12-05.
- **[A2]** [Antigravity: Other editors ACP](https://antigravity.google/docs/ide/extensions/acp) — дата документа: не указана; доступ: 2026-12-05.
- **[A3]** [Antigravity: /usage](https://antigravity.google/docs/cli/commands/usage/) — дата документа: не указана; доступ: 2026-12-05.
- **[A4]** [Google developer forum: quota integration answer](https://discuss.ai.google.dev/t/is-read-only-usage-quota-checking-allowed-for-third-party-apps-cli-usage-vs-oauth-token/203779/2) — дата документа: 2026-11-23; доступ: 2026-12-05.
- **[A5]** [Google developer forum: unanswered clarification after terms revision](https://discuss.ai.google.dev/t/third-party-acp-chat-integration-and-quota-reporting-under-revised-section-6/208377) — дата документа: 2026-12-02; доступ: 2026-12-05.
- **[A6]** [Antigravity: authentication](https://antigravity.google/docs/install/) — дата документа: не указана; доступ: 2026-12-05.
- **[A7]** [Antigravity: FAQ](https://antigravity.google/docs/faq/) — дата документа: не указана; доступ: 2026-12-05.
- **[KS1]** [MoonshotAI/kimi-code: packages/oauth/src/oauth.ts](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/oauth/src/oauth.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[KS2]** [MoonshotAI/kimi-code: packages/oauth/src/managed-usage.ts](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/oauth/src/managed-usage.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[KS3]** [MoonshotAI/kimi-code: packages/oauth/src/managed-userinfo.ts](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/oauth/src/managed-userinfo.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[KS4]** [MoonshotAI/kimi-code: packages/oauth/src/oauth-manager.ts](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/oauth/src/oauth-manager.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[KS5]** [MoonshotAI/kimi-code: packages/node-sdk/src/auth.ts](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/node-sdk/src/auth.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[KS6]** [MoonshotAI/kimi-code: packages/oauth/src/constants.ts](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/oauth/src/constants.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[KS7]** [MoonshotAI/kimi-code: packages/oauth/src/region.ts](https://github.com/MoonshotAI/kimi-code/blob/c2dcfe7280189f02561ee1f488958d3681ec792c/packages/oauth/src/region.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[QS1]** [QwenLM/qwen-code: packages/harness/core/src/qwen/subscription/oauth-client.ts](https://github.com/QwenLM/qwen-code/blob/55e28d3055fe292d7875a10a21e2d1caaf5d6fbc/packages/harness/core/src/qwen/subscription/oauth-client.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[QS2]** [QwenLM/qwen-code: packages/core/src/utils/subscription-quota.ts](https://github.com/QwenLM/qwen-code/blob/55e28d3055fe292d7875a10a21e2d1caaf5d6fbc/packages/core/src/utils/subscription-quota.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[QS3]** [QwenLM/qwen-code: packages/harness/cli/src/acp/acpSessionQuota.ts](https://github.com/QwenLM/qwen-code/blob/55e28d3055fe292d7875a10a21e2d1caaf5d6fbc/packages/harness/cli/src/acp/acpSessionQuota.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[GS1]** [google-gemini/gemini-cli: packages/core/src/code_assist/oauth2.ts](https://github.com/google-gemini/gemini-cli/blob/8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6/packages/core/src/code_assist/oauth2.ts) — дата документа: не указана; доступ: 2026-12-05.
- **[GS2]** [google-gemini/gemini-cli: packages/cli/src/ui/commands/statsCommand.ts](https://github.com/google-gemini/gemini-cli/blob/8ba1fdb293b6647f5f66a0a2fe91cb590d16b6f6/packages/cli/src/ui/commands/statsCommand.ts) — дата документа: не указана; доступ: 2026-12-05.

