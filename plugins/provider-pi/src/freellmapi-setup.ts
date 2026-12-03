export function freeLlmApiSetup(language: "en" | "ru") {
  const ru = language === "ru";
  return {
    title: ru
      ? "FreeLLMAPI — необязательное подключение"
      : "FreeLLMAPI — optional connection",
    description: ru
      ? "Локальный шлюз выбирает доступную модель у сторонних провайдеров с бесплатными тарифами. Это дополнительный источник моделей для Pi, а не бесплатный доступ к вашей подписке ChatGPT или Claude."
      : "A local gateway routes requests to available models from third-party providers with free tiers. It adds models to Pi; it does not provide free access to your ChatGPT or Claude subscription.",
    disclosure: ru
      ? "Запросы и переданный контекст уходят выбранному провайдеру. Действуют его правила и лимиты; доступность и качество меняются. Для локального шлюза нужен Docker. Пока вы не начнёте настройку, ничего не устанавливается и не включается."
      : "Requests and included context go to the selected provider. Its terms and limits apply; availability and quality vary. The local gateway needs Docker. Nothing is installed or enabled until you start setup.",
    action: ru ? "Настроить с помощником" : "Set up with assistant",
    skip: ru ? "Не сейчас" : "Not now",
    review: ru
      ? "Откроется черновик запроса. Проверьте и отправьте его, чтобы начать настройку."
      : "A draft request will open. Review and send it to start setup.",
    prompt: ru
      ? "Настрой необязательное подключение FreeLLMAPI к Pi в этой IDE на выбранной машине. Сначала проверь ОС, Docker и существующие подключения, чтобы ничего не дублировать. Перед передачей кода сторонним провайдерам объясни, какие данные уйдут и какие лимиты действуют. Используй официальный закреплённый релиз FreeLLMAPI, локальный интерфейс 127.0.0.1 и постоянное хранилище; Docker не устанавливай без отдельного согласия. Подключи шлюз через поддерживаемую конфигурацию Pi, сохрани ключи в зашифрованном хранилище IDE и покажи только реально доступные модели. Секреты не запрашивай в чате. Проверь один короткий запрос без приватного кода. Текущего провайдера и модель не переключай автоматически. Личные ключи, базу, историю, подключения и конфигурацию не включай в git или релизы. Если чего-то не хватает, сообщи точный необходимый шаг."
      : "Set up an optional FreeLLMAPI connection for Pi in this IDE on the selected machine. First inspect the OS, Docker and existing connections to avoid duplicates. Explain what data will leave the machine and provider limits before sending code to external providers. Use an official pinned FreeLLMAPI release, bind the gateway to 127.0.0.1, and persist its data. Do not install Docker without separate consent. Connect through supported Pi configuration, store keys in the IDE encrypted environment store, and list only available models. Never request secrets in chat. Verify one short request without private code. Do not switch the current provider or model automatically. Keep personal credentials, database, history, connections and configuration out of git and releases. Report any missing prerequisite precisely.",
  };
}
