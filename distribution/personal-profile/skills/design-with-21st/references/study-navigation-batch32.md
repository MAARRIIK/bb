# Navigation study — batch 32

2 декабря 2026: проверены desktop-демо и опубликованные бандлы. Клавиатурное управление и лицензии отдельно не проверены.

## Строка команд File/Edit/View

- URL: https://21st.dev/@olivier_1b6cd5bc/components/menubar-1
- Вывод: Отключённый Help делает недоступное действие видимым.
- Подтверждение и ограничения: В демо File получил фокус, но список не появился; код бандла загружен, конкретная анимация раскрытия не установлена. Preview: https://cdn.21st.dev/larsen66/menubar-1/default/bundle.1753379322476.html
- verified_motion: false

## Пиксельное меню приложения

- URL: https://21st.dev/@OrcDev/components/8bit-menubar
- Вывод: Контрастная стилизация может сочетаться с командами, разделителями и сокращениями.
- Подтверждение и ограничения: File раскрыт; измерение requestAnimationFrame: opacity 0 → 0.347 → 1, scale 0.95 → 1, Y −8 → 0 px за 150 мс; бандл задаёт fade, zoom и slide, duration 0.15s. Preview: https://cdn.21st.dev/larsen66/8bit-menubar/default/bundle.1780150144699.html
- verified_motion: true

## Меню действий редактора

- URL: https://21st.dev/@preetsuthar17/components/menubar
- Вывод: Иконки и сокращения рядом с командами ускоряют поиск.
- Подтверждение и ограничения: File раскрыл New File и Save с сокращениями; HTML-бандл изучен, конкретная анимация раскрытия не установлена, движение не измерено. Preview: https://cdn.21st.dev/preetsuthar17/menubar/default/bundle.1753354963067.html
- verified_motion: false

## Меню браузерного типа

- URL: https://21st.dev/@sean0205/components/menubar
- Вывод: Группировать команды разделителями и отмечать недоступные пункты.
- Подтверждение и ограничения: File раскрыл New Tab, New Window, disabled Incognito, Share и Print; в бандле fade/zoom/slide, CSS fallback 0.15s; живое движение не измерено. Preview: https://cdn.21st.dev/sean0205/menubar/default/bundle.1757493302978.html
- verified_motion: false

## Стандартное меню приложения

- URL: https://21st.dev/@shadcn/components/menubar
- Вывод: Знакомая строка File/Edit/View/Profiles даёт компактный доступ к командам.
- Подтверждение и ограничения: File раскрыт, видны сокращения, разделители и disabled пункт; в коде классы fade/zoom/slide, длительность по этому бандлу не подтверждена; движение не измерено. Preview: https://cdn.21st.dev/bundled/950.html
- verified_motion: false

## Компактный триггер меню

- URL: https://21st.dev/@uiable/components/menubar-compact
- Вывод: Иконочный триггер экономит место, но требует понятной подписи для доступности.
- Подтверждение и ограничения: Иконочный menuitem получил фокус, список не появился; в бандле есть duration-100 и классы анимации, их связь с этим состоянием не подтверждена. Preview: https://cdn.21st.dev/uiable/menubar-compact/default/bundle.1790077606452-13ba211e-1b53-484d-bf3f-0a574b42a454.html
- verified_motion: false

