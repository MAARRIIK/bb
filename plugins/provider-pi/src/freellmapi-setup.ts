export function freeLlmApiSetup(language: "en" | "ru") {
  const ru = language === "ru";
  return {
    title: ru
      ? "FreeLLMAPI — необязательное подключение"
      : "FreeLLMAPI — optional connection",
    description: ru
      ? "Локальный шлюз даёт доступ к моделям сторонних провайдеров с бесплатными тарифами. Помощник настроит полный доступный каталог моделей. Это дополнительный источник моделей для Pi, а не бесплатный доступ к вашей подписке ChatGPT или Claude."
      : "A local gateway routes requests to models from third-party providers with free tiers. The assistant will configure the full available model catalog. It adds models to Pi; it does not provide free access to your ChatGPT or Claude subscription.",
    disclosure: ru
      ? "Запросы и переданный контекст уходят выбранному провайдеру. Действуют его правила и лимиты; доступность и качество меняются. Для локального шлюза нужен Docker. Пока вы не начнёте настройку, ничего не устанавливается и не включается."
      : "Requests and included context go to the selected provider. Its terms and limits apply; availability and quality vary. The local gateway needs Docker. Nothing is installed or enabled until you start setup.",
    action: ru ? "Настроить с помощником" : "Set up with assistant",
    skip: ru ? "Не сейчас" : "Not now",
    review: ru
      ? "Откроется черновик запроса. Проверьте и отправьте его, чтобы начать настройку."
      : "A draft request will open. Review and send it to start setup.",
    prompt: ru
      ? "Настрой необязательное подключение FreeLLMAPI к Pi в этой IDE на выбранной машине. Сначала проверь ОС, Docker и существующие подключения, чтобы ничего не дублировать. Перед передачей кода сторонним провайдерам объясни, какие данные уйдут и какие лимиты действуют. Используй официальный закреплённый релиз FreeLLMAPI, локальный интерфейс 127.0.0.1 и постоянное хранилище; Docker не устанавливай без отдельного согласия. Подключи шлюз через поддерживаемую конфигурацию Pi, сохрани ключи в зашифрованном хранилище IDE и настрой все модели, доступные через подключённых провайдеров. Получи полный каталог через API шлюза и конфигурацию провайдеров: не ограничивайся выбранными названиями или фиксированным списком. Сохрани реальные идентификаторы, возможности и ограничения моделей; неподтверждённые возможности не объявляй. Отдельно покажи провайдеров, для которых не хватает ключей, входа или квоты, и предложи подключить их через защищённый ввод. После подключения обнови весь каталог. Недоступные модели не помечай рабочими. Секреты не запрашивай в чате. Проверь один короткий запрос без приватного кода. Текущего провайдера и модель не переключай автоматически. Личные ключи, базу, историю, подключения и конфигурацию не включай в git или релизы. Если чего-то не хватает, сообщи точный необходимый шаг."
      : "Set up an optional FreeLLMAPI connection for Pi in this IDE on the selected machine. First inspect the OS, Docker and existing connections to avoid duplicates. Explain what data will leave the machine and provider limits before sending code to external providers. Use an official pinned FreeLLMAPI release, bind the gateway to 127.0.0.1, and persist its data. Do not install Docker without separate consent. Connect through supported Pi configuration, store keys in the IDE encrypted environment store, and configure every model available through connected providers. Discover the full catalog through the gateway API and provider configuration; do not use a shortlist or hardcoded model names. Preserve actual model IDs, capabilities and limits; do not advertise unverified capabilities. Separately list providers missing credentials, sign-in or quota, and offer to connect them through secure input. Refresh the entire catalog after connecting providers. Do not mark unavailable models as working. Never request secrets in chat. Verify one short request without private code. Do not switch the current provider or model automatically. Keep personal credentials, database, history, connections and configuration out of git and releases. Report any missing prerequisite precisely.",
  };
}
