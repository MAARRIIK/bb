# Диалог v2

Шесть самостоятельных статичных HTML artboard 1600×1000: drawer-closed, drawer-open, running, stopped, error и approval. В каждом локальный CSS, встроенные SVG icons и data-dc-id для комментариев. tweaks.css подключён перед общим compact.css, design.json описывает artboards.

Sidebar восстановлен по проверенному screenshot текущей IDE personal-profile-dark.png и текущему коду plugins/navigation/app/TopList.tsx. Сохранены desktop topbar 44px, панель320px, AI IDE с brain icon, filled Новый диалог, outlined Поиск, Инструменты, Проекты/Threads. Нижний footer содержит только Настройки; актуальный состав default navigation описан ниже. Содержимое проектов демонстрационное; личные данные и пути не перенесены.

По brief: развитие A, панель по умолчанию закрыта. В открытом состоянии она занимает444px и сжимает центр, без overlay и затемнения. Toolbar содержит Изменения/Файлы/Терминал/Браузер и явный крестик; активный раздел имеет текст и янтарное подчёркивание. Пользовательское сообщение ограничено естественной шириной текста. Убраны дублирующие ready-блоки. Вторичный текст заметнее: базовый muted #B4B5B8.

Существующие компоненты 21st не импортировались. Использованы прочитанные design-with-21st, accepted IDE direction и ранее изученные sidebar/composer patterns. Это не production и не SPA; нет scripts, сети и обработчиков.

## Иконки и состояния

Ручные приближения заменены на точные production иконки: logo из plugins/tailgrids-ide/brain.tsx, остальные — реальные SVG node arrays Hugeicons4.3.5 по shared-ui registry. Источники и лицензия: ICONS.md, icon-sources.json, LICENSE-HUGEICONS.md. Все использованные иконки найдены; сторонние зависимости не устанавливались.

Добавлены running/stopped/error/approval — каждый HTML+PNG1600×1000, data-dc-id, зарегистрирован в design.json. Running показывает Stop и черновик дополнения. Stopped — явный итог и обычный composer. Error — локальная карточка с Повторить/Подробности и сохранённым текстом. Approval — конкретная команда, Разрешить/Отклонить и область действия разрешения. Это только статичные состояния, а не работающая логика.

## Уточнение sidebar от пользователя

Новый feedback: default navigation сверху — Новый диалог, Поиск, Команды(2), Модели и аккаунты, Автоматизации, Расход и лимиты, Диагностика, Браузер; остальное внутри Инструменты. Ширина320px сохранена, строки34px, текст13px. Проекты/Threads ниже. Footer только Настройки без дублирующих Расход/Диагностика/mobile. В accounts активны Модели и аккаунты; в dialog активен проектный Экран окружений. Иконки — точные Hugeicons и production brain, оформление screenshot1:1 не копируется.

## Актуальная общая правка

Общий `../shared-controls/compact.css` подключён последним: светлые pill-действия #F1F1F2/#1C1D1F и более компактные блоки. Размеры шрифтов и принятый sidebar сохранены. В пяти состояниях диалога Send разделён на исходный return arrow и точный chevron; в running остаётся Stop. Сравнения с before и текущие проверки — `../shared-controls/README.md`.
