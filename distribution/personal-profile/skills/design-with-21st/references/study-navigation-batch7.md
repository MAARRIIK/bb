# Изучение навигации 21st: седьмая выборка

2 декабря 2026 года: проверены нажатия в desktop-демо и параметры в опубликованных бандлах. Снимки подтверждают состояние, а не визуальное качество анимации; клавиатура и лицензии отдельно не проверены.

## proximity-sidebar

- URL: https://21st.dev/@amitgajare2/components/proximity-sidebar
- Назначение: Компактная навигация по разделам длинной страницы
- Вывод: Мини-карта может сохранять имена разделов доступными и давать быстрый переход, занимая мало места.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/amitgajare2/proximity-sidebar/default/bundle.1790347251050-876c1e81-a564-4bd7-96e9-7ade636abfd2.html: нажата Go to Motion, снимок подтверждает фокус, но не положение прокрутки. Код: scrollIntoView smooth или auto при reduced motion, ширина штриха spring 320/34 mass 0.7. Фактическая прокрутка и hover не проверены.

## dashboard-sidebar

- URL: https://21st.dev/@arunjdass/components/dashboard-sidebar
- Назначение: Иерархическая панель рабочего пространства
- Вывод: Вложенные пункты и счётчики помогают организовать навигацию при множестве разделов.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/arunjdass/dashboard-sidebar/default/bundle.1781812420628.html: нажат Projects; снимок после нажатия содержит Active и Archived, но не подтверждает визуальное раскрытие из-за сохранённого DOM. Код: переключение grid-template-rows и opacity 300 мс ease-in-out, стрелка 200 мс. Семантический снимок показывает generic вместо кнопок; клавиатура не проверена.

## liquid-glass-expandable-sidebar

- URL: https://21st.dev/@automateflows/components/liquid-glass-expandable-sidebar
- Назначение: Сворачиваемая боковая навигация рабочей области
- Вывод: После сворачивания сохранять доступные имена иконок и счётчики в названиях, чтобы уменьшение ширины не скрывало назначение.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/automate_flows/liquid-glass-expandable-sidebar/default/bundle.1794946244577-1b3058d8-4db3-4799-8e31-969c72f3d53f.html: Collapse navigation меняется на Expand navigation, поиск и текстовые подписи скрыты, имена ссылок сохраняются. Код: ширина 260→68 px, индикатор выбора GSAP duration 0.4/et с power2.out при допустимом движении. Длительность сворачивания и клавиатура не проверены.

## settings-sidebar-accordion

- URL: https://21st.dev/@cnippet-dev/components/settings-sidebar-accordion
- Назначение: Настройки, сгруппированные в раскрывающиеся разделы
- Вывод: Разделы могут оставаться открытыми одновременно, сохраняя видимыми несколько групп настроек.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/cnippet.dev/settings-sidebar-accordion/default/bundle.1787116782853-95a0d7d3-7ad4-4011-9235-c5e4bad09f82.html: Security раскрыт с четырьмя ссылками, Account остаётся раскрытым. Код: height панели 200 мс ease-in-out, вращение стрелки 200 мс. Ссылки и клавиатура не проверены.

## glass-sidebar

- URL: https://21st.dev/@deepraj21/components/glass-sidebar
- Назначение: Сворачиваемая панель библиотеки
- Вывод: Компактный режим сохраняет доступные имена кнопок, скрывая видимые подписи для экономии ширины.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/deepraj21/glass-sidebar/default/bundle.1792636237226-b43862c4-ffa7-4eed-98d3-2461434b73c9.html: Collapse sidebar меняется на Expand sidebar, кнопки Home и Inbox остаются в снимке. Код: ширина 240→60 px, transition width 400 мс cubic-bezier(.32,.72,0,1). Счётчик скрывается в компактном режиме; клавиатура не проверена.

## rail-panel-sidebar

- URL: https://21st.dev/@dhxwhy/components/rail-panel-sidebar
- Назначение: Панель разделов с контекстным содержимым
- Вывод: Узкая колонка разделов может менять соседнюю закреплённую панель, сохраняя поиск и действия в контексте.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/dhxwhy/rail-panel-sidebar/default/bundle.1794138834567-8b63bad1-fd20-49ec-a3f2-1fb378f05e51.html: Projects открывает регион проектов и поиск Search projects. Код: индикатор перемещается 240 мс cubic-bezier(.45,0,.2,1); учитывается prefers-reduced-motion, задержка закрытия peek 150 мс. Закрепление, hover peek и reduced motion не проверены.
