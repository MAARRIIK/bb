# Изучение навигации 21st: восемнадцатая выборка

2 декабря 2026 года: проверены нажатия в desktop-демо и параметры в опубликованных бандлах. Снимки подтверждают состояние, а не визуальное качество анимации; клавиатура и лицензии отдельно не проверены.

## sterling-gate-kinetic-navigation

- URL: https://21st.dev/@hardikkashiyani123456788/components/sterling-gate-kinetic-navigation
- Назначение: Полноэкранное меню с кинетическим раскрытием
- Вывод: Крупное меню может выделить основные направления для визуального сайта.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/hardikkashiyani123456788/sterling-gate-kinetic-navigation/default/bundle.1770546943886.html: Menu раскрывает ссылки About us, Our work, Services. Код GSAP сдвигает панели за 575 мс со stagger 120 мс и элементы меню со stagger 50 мс. Плавность, закрытие и клавиатура не проверены.

## navigation-menu-4

- URL: https://21st.dev/@olivier_1b6cd5bc/components/navigation-menu-4
- Назначение: Меню справочника с краткими описаниями
- Вывод: Подменю с описаниями позволяет понять назначение раздела до перехода.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/larsen66/navigation-menu-4/default/bundle.1753379007471.html: Handbook expanded, видны Styling и Animation. Код стрелки rotate 180 за 200 мс ease-in-out; длительность панели не установлена. Клавиатура не проверена.

## 3d-adaptive-navigation-bar

- URL: https://21st.dev/@rhllom/components/3d-adaptive-navigation-bar
- Назначение: Компактная раскрываемая навигация
- Вывод: Компактный элемент может раскрывать список разделов по действию.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/omrohilla6/3d-adaptive-navigation-bar/default/bundle.1762522751148.html: нажатие Home раскрывает кнопки Home, Problem, Solution, Contact. Код использует spring stiffness 220 damping 25 mass 1. Дальнейшая навигация и клавиатура не проверены.

## animate-navigation

- URL: https://21st.dev/@socolled/components/animate-navigation
- Назначение: Навигация с hover-подложкой
- Вывод: Временная подложка подчёркивает пункт под указателем без постоянного выделения.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/aghasisahakyan1/animate-navigation/default/bundle.1756604833439.html: About получает фокус, выбранное состояние не подтверждено. Код реагирует на mouse enter/leave; фон opacity/scale duration 200 мс. Hover визуально и клавиатура не проверены.

## navigation-menu

- URL: https://21st.dev/@shadcn/components/navigation-menu
- Назначение: Меню документации компонентов
- Вывод: Вложенные ссылки с краткими описаниями позволяют ориентироваться в библиотеке.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/bundled/808.html: Components expanded, видны Alert Dialog и Hover Card. Код viewport содержит animate-in/out, zoom-in-90 и zoom-out-95; точная длительность не установлена. Клавиатура не проверена.

## floating-dock-navigation

- URL: https://21st.dev/@erikvalencia1/components/floating-dock-navigation
- Назначение: Плавающий док иконок
- Вывод: Подпись при наведении помогает распознать иконку, но доступное имя нужно сохранять всегда.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/erikvalencia1/floating-dock-navigation/default/bundle.1759611633848.html: вторая кнопка получает фокус и имя Search. Код: увеличение под указателем scale 1.4 и соседей 1.2/1.1, transition 300 мс ease-out; выбор хранится локально. Другие кнопки без имён в начальном снимке; клавиатура не проверена.
