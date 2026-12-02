# Изучение навигации 21st: четвёртая выборка

2 декабря 2026 года: проверены нажатия в desktop-демо и параметры в опубликованных бандлах. Снимки подтверждают состояние, а не визуальное качество анимации; клавиатура и лицензии отдельно не проверены.

## theme-tabs

- URL: https://21st.dev/@designali-in/components/theme-tabs
- Назначение: Переключение светлой, тёмной и системной темы
- Вывод: Подписанный сегментный выбор объясняет значение пиктограмм и отображает активный режим.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/designali-in/theme-tabs/default/bundle.1752763216825.html: выбор Dark синхронно меняет выбранный пункт в обеих группах. Код бандла: подложка spring stiffness 500 damping 30. У первой группы в снимке нет доступных имён вкладок; фактическая смена цветов и клавиатура не проверены.

## animated-tabs

- URL: https://21st.dev/@educalvolpz/components/animated-tabs
- Назначение: Три варианта представления общего выбора раздела
- Вывод: Одна модель выбора может управлять подчёркнутым, pill и сегментным представлениями; достаточно одного понятного индикатора в контексте.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/educalvolpz/animated-tabs/default/bundle.1787126739325-a5b5a54a-f5d1-4b86-8629-3a05847c7818.html: выбор Profile синхронно меняет все три группы. Код: layout spring duration 0.25 с bounce 0.05; при reduced motion duration 0. Реальное действие клавиатуры и reduced motion не проверено.

## r-tabs

- URL: https://21st.dev/@edwinvakayil/components/r-tabs
- Назначение: Вкладки рабочего пространства с содержимым
- Вывод: Смена вкладки может мягко подстраивать панель под новый объём текста; для рабочих интерфейсов эффект следует проверять на читаемость.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/edwinvakayil/r-tabs/default/bundle.1787182828412-c2770d6f-d04a-4a66-9106-958c4b2de2a7.html: выбран Analytics, панель показывает соответствующий текст. Код: вход панели blur 7→0 px, opacity 0.72→1, scale 0.988→1, y 8→0; spring 220/24 mass 0.85, filter 0.24 с и opacity 0.18 с. Визуальная плавность и reduced motion не проверены.

## segmented-tabs

- URL: https://21st.dev/@emiralbayrak038/components/segmented-tabs
- Назначение: Сегментный выбор раздела и режима представления
- Вывод: Одинаковый принцип индикатора работает как для подписанных разделов, так и компактных режимов с доступными именами иконок.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/emiralbayrak038/segmented-tabs/default/bundle.1795792003429-c9f74bd8-6ee9-4e7d-9af6-463dcae0ce10.html: Billing выбран, панель показывает тариф и оплату. Код: общий индикатор spring stiffness 500 damping 38. Действие Update, клавиатура и анимация в reduced motion не проверены.

## animated-tabs-background

- URL: https://21st.dev/@erikvalencia1/components/animated-tabs-background
- Назначение: Перемещаемая подложка для пунктов навигации
- Вывод: Подложка, следующая за указателем, даёт обратную связь при наведении; постоянное выбранное состояние нужно реализовывать отдельно, если оно важно.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/erikvalencia1/animated-tabs-background/default/bundle.1759156368753.html: нажат Second Item, снимок не подтверждает выбор или переход. Код демо использует default hoverable: onMouseEnter обновляет активный фон, onMouseLeave сбрасывает; spring stiffness 300 damping 30, transition-colors 200 мс. Hover визуально и доступность с клавиатуры не проверены; элементы в снимке generic.

## tabs-roving-focus

- URL: https://21st.dev/@haassiib/components/tabs-roving-focus
- Назначение: Вкладки с количеством и отключённым разделом
- Вывод: Счётчик можно добавить к имени вкладки, а недоступный раздел явно отключить; связанная панель сохраняет контекст выбора.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/haassiib/tabs-roving-focus/default/bundle.1791904185075-42ddd406-bb32-42a8-9f3b-459af6ad3413.html: Members 8 выбран, показана панель members; Archived отмечен disabled. Код: transition-colors с дефолтом CSS 150 мс cubic-bezier(.4,0,.2,1); ArrowLeft/Right переходят между доступными вкладками. Реальное управление клавиатурой не проверено.
