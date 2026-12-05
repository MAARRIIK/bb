# Interactive AI IDE prototype

Это интерактивный прототип интерфейса нашей IDE. Он не вызывает модели, не запускает CLI и не выполняет реальные команды.

## Запуск

Открыть через локальный HTTP-сервер: `python3 -m http.server 8767 --bind 127.0.0.1`, затем `/design/ai-ide-interactive/index.html`. Если распакован отдельный ZIP — открыть `/index.html`. ES modules требуют HTTP, простое открытие через file:// не поддерживается.

Состояние сохраняется в localStorage с ключом ai-ide-interactive-v2. Настройки → Сбросить возвращает исходные учебные данные. Настройки → Экспортировать скачивает JSON.

## Работает в макете

- Новый диалог, учебная отправка, немедленный Stop, повторная отправка.
- Compact model picker у composer: поставщик, модель, аккаунт, reasoning. Изменения применяются сразу.
- Skills popup с поиском, описанием и вставкой указания в запрос. Каталог из 267 уникальных имён и описаний доступных навыков IDE; без файловых путей и личных настроек.
- Несколько профилей Codex, Claude Code, Antigravity, Qwen Code, Kimi Code, Ollama. Создание, учебный вход, переименование, удаление с отменой и назначение по умолчанию.
- Несколько команд: создание, копирование и удаление с отменой.
- Конструктор: роли, провайдер, аккаунт, модель, права, папка, связи точками/перетаскиванием, перемещение ролей, масштаб, полный экран.
- Очередь: задачи, назначение через форму и drop на роль, статусы и фильтры.
- Ручная пошаговая/автоматическая учебная симуляция, пауза и общая остановка. После перезагрузки симуляция не возобновляется сама.
- Обмен и память команды; поиск; настройки; ручные задания; просмотр файлов/diff, учебный терминал и предпросмотр.
- Учебный помощник с карточкой изменения и явным применением.
- Анимации открытия/закрытия и связей; поддержка prefers-reduced-motion и настройки отключения.

Учебное расписание автоматизации не является работающим системным scheduler. Учебные лимиты не являются реальными квотами. Каталог моделей — пример для прототипа, не подтверждение прав на модели.

## Архитектура настоящей интеграции

### provider-accounts

Отдельный плагин для учёта профилей и UI настройки аккаунтов. Профиль хранит providerId, accountId, hostId, имя, состояние, безопасную ссылку на credentials, capabilities и доступные usage snapshots.

Плагин не должен сам менять глобальный вход CLI при каждом переключении. Изоляция credentials/config/session зависит от конкретного CLI и проверяется адаптером. Не все провайдеры гарантированно позволяют несколько одновременных подписочных входов. Если изоляция недоступна, UI должен показывать ограничение, а не создавать ложное ощущение независимости.

Пул API-ключей не равен нескольким подписочным аккаунтам. Реальные пароли, OAuth tokens и профили не попадают в git, дистрибутив и релизы.

### agent-teams

Отдельный плагин команд: CRUD нескольких составов, роли, связи, задачи, отображение выполнения. Роль ссылается на provider-accounts по accountId и сохраняет provider/model/reasoning/permissions/environment.

Реальное исполнение использует существующие BB threads/workflows, queue и механизмы отмены. Нельзя реализовать Stop только визуальным изменением статуса: требуется остановка корня, дочерних агентов, процессов и отложенных задач.

### Ядро IDE

Может потребоваться контракт выбора accountId на уровне provider dispatch и возобновления сессии. Существующий SDK нужно проверить перед реализацией; текущий прототип не утверждает, что всех нужных расширений уже достаточно.

Редизайн применяется к существующим React-компонентам, теме, composer renderer, sidebar/thread-list и secondary panels. Не заменять host и plugin slots статическим HTML.

Проверенные исходные точки: apps/app/src/components/pickers/ModelReasoningPicker.tsx и ModelReasoningMenu.tsx; plugins/skills/app/composer-popup.tsx; apps/app/src/components/settings/ProvidersSettingsSection.tsx; apps/app/src/components/promptbox/ComposerBox.tsx; plugins/composer/src; apps/app/src/components/secondary-panel; plugins/thread-list/app.

## Motion / сравнение навыков

Основной выбор — design-with-21st. Сравнены:
- Animated Beam, Dillion Verma / Magic UI: перенос активности по кривой подходит для связи ролей. Проверены публичный исходник и MIT license. В прототипе — перенос SVG-идеи в vanilla JS/SMIL с нейтральной линией и янтарным градиентом, без React/Motion dependency. Это адаптация, а не неизменённый React-компонент.
- Animated Drawer на 21st: нижняя панель с меняющейся высотой, избыточна для нашего desktop picker; не импортировалась.
- ui-animation: вспомогательные правила прерываемости, короткой обратной связи, focus и reduced motion. Основная палитра и отбор референсов остаются в design-with-21st.

Источники:
https://21st.dev/@dillionverma/components/animated-beam
https://magicui.design/docs/components/animated-beam
https://github.com/magicuidesign/magicui/blob/main/apps/www/registry/magicui/animated-beam.tsx
https://github.com/magicuidesign/magicui/blob/main/LICENSE.md
https://21st.dev/@arihantcodes_1f7b8c4d/components/animated-drawer

## Проверка

interaction-check.js — браузерный UI smoke harness для Browser Automation IDE. Первые 28 сценариев прошли: все 6 провайдеров, команды, роли, связи, drop задач, шаг/пауза/Stop, compact pickers, диалог после Stop, панели, помощник, поиск, настройки и сохранение после перезагрузки. Это проверка прототипа, не настоящих провайдеров.

