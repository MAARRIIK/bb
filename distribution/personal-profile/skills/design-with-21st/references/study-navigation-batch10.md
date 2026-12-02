# Изучение навигации 21st: десятая выборка

2 декабря 2026 года: проверены нажатия в desktop-демо и параметры в опубликованных бандлах. Снимки подтверждают состояние, а не визуальное качество анимации; клавиатура и лицензии отдельно не проверены.

## glassmorphism-navigation

- URL: https://21st.dev/@akashsingh890901-crypto/components/glassmorphism-navigation
- Назначение: Навигация с переключением темы
- Вывод: Кнопка темы должна менять доступное имя вместе с действием.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/akashsingh890901-crypto/glassmorphism-navigation/default/bundle.1782065686830.html: после нажатия имя меняется на Switch to light mode. Код: иконка вращается spring stiffness 200 damping 15, кнопка transition-all 300 мс. Визуальная смена темы не проверена.

## adaptive-notch-navigation-bar

- URL: https://21st.dev/@arunachalam/components/adaptive-notch-navigation-bar
- Назначение: Панель разделов с логотипом и действиями
- Вывод: Активный раздел можно выделить подложкой, оставляя подписи и отдельное действие выхода.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/arunachalam/adaptive-notch-navigation-bar/default/bundle.1787918173386-e6ad4a2b-6ae9-45fe-b28a-070ed5cbaaaa.html: Profiles становится selected. Код: подложка spring stiffness 400 damping 30. Перестановка панели, выход и клавиатура не проверены.

## liquid-glass-contour-navigation

- URL: https://21st.dev/@automateflows/components/liquid-glass-contour-navigation
- Назначение: Навигация по разделам с контурным индикатором
- Вывод: Короткие подписи и значок обновления помогают различать разделы.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/automateflows/liquid-glass-contour-navigation/default/bundle.1795996875556-4af06823-2b0c-4261-bbcc-86ffe1476bd8.html: Materials получает фокус; выбранное состояние снимком не подтверждено. Код обработчика отменяет переход и обновляет activeId; точные параметры движения не установлены. Визуальный результат не проверен.

## liquid-glass-spotlight-navigation

- URL: https://21st.dev/@automateflows/components/liquid-glass-spotlight-navigation
- Назначение: Навигация консоли с индикатором активного пункта
- Вывод: В доступное имя можно включить количество открытых событий.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/automateflows/liquid-glass-spotlight-navigation/default/bundle.1795997052056-c862089b-26ab-4226-b845-8fdbadabd535.html: Services получает фокус; снимок не подтверждает активное состояние. Код обновляет activeId и анимирует scale индикатора за 520 мс ease-out. Визуальное движение не проверено.

## dorpdown-navigation

- URL: https://21st.dev/@ln-dev7/components/dorpdown-navigation
- Назначение: Выпадающее меню продуктовых категорий
- Вывод: Меню с группами и пояснениями помогает выбрать продукт до перехода.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/bundled/618.html: Products раскрывает группы DX Platform и Managed Infrastructure. Код задаёт hover transition-colors 300 мс; конкретная длительность появления меню не установлена. Клавиатура не проверена.

## motion-navigation-menu

- URL: https://21st.dev/@paceui/components/motion-navigation-menu
- Назначение: Меню документации с раскрывающимися разделами
- Вывод: Список названий с короткими описаниями помогает выбрать нужный компонент.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/paceui/motion-navigation-menu/default/bundle.1795593394939-2ed3eece-c916-4f5e-9e4d-ebbcddf524dd.html: Components становится expanded, показывая Accordion, Combobox и другие пункты. Код ссылки задаёт transition duration 150 мс easeOut; CSS содержит ending-style duration 150 мс. Полная анимация viewport и клавиатура не проверены.
