# Исследование disclosure-компонентов 21st: партия 14

Проверено 2 декабря 2026 года: шесть новых примеров, клик или наведение и снимок через 700 мс, а также просмотр опубликованного бандла. Неоднозначные состояния помечены отдельно.

## [stepper — @originui](https://21st.dev/@originui/components/stepper)

**Назначение:** Числовой индикатор этапов.

**Урок:** При использовании одних чисел отдельно проверять, как объявляется текущая позиция.

**Доказательство:** Клик 3 выполнился, но доступный снимок изменился только на active; смена текущего этапа не подтверждена. Бандл просмотрен, параметры движения перехода не установлены. Бандл: https://cdn.21st.dev/originui/stepper/default/bundle.1788794365120-5fbbe83a-13f7-4439-b509-84358c2a9435.html

## [stepper — @kevingirelli](https://21st.dev/@kevingirelli/components/stepper)

**Назначение:** Возврат к завершённому этапу заказа.

**Урок:** Разрешать возврат к пройденному этапу, блокируя будущие.

**Доказательство:** Клик Completed Cart изменил его на Current, Shipping стал Upcoming и disabled. В CSS reduced motion отключает transition; точная длительность перехода не установлена. Бандл: https://cdn.21st.dev/kevingirelli/stepper/default/bundle.1791039699246-0e0b2d50-d191-435f-8bc1-b78f86abf8ec.html

## [tanstack-charts-pinned-nested-chart-tooltip — @paceui](https://21st.dev/@paceui/components/tanstack-charts-pinned-nested-chart-tooltip)

**Назначение:** Разбивка значений энергетического графика.

**Урок:** Для нескольких метрик одной даты объединять значения в одной подписи с единицами.

**Доказательство:** Наведение показало Jun Energy Summary: потребление 940 kWh, солнечное использование 678 kWh и генерация 1050 kWh. Код графика задаёт spring 170/18/1; движение подсказки отдельно не установлено, закрепление не проверено. Бандл: https://cdn.21st.dev/paceui/tanstack-charts-pinned-nested-chart-tooltip/default/bundle.1795658118132-b7dbc459-a42b-4ffd-9fc9-39a7adee4a6a.html

## [quick-tooltip-actions — @suraj-xd](https://21st.dev/@suraj-xd/components/quick-tooltip-actions)

**Назначение:** Быстрое действие рядом с выбором.

**Урок:** Показывать дополнительное действие контекстно, оставляя выбор доступным.

**Доказательство:** Наведение на combobox добавило кнопку без доступного имени; её назначение и действие не проверены. В CSS присутствуют duration-300 и fade/zoom, связь с появившейся кнопкой не установлена. Бандл: https://cdn.21st.dev/suraj-xd/quick-tooltip-actions/default/bundle.1748972490038.html

## [tooltip — @preetsuthar17](https://21st.dev/@preetsuthar17/components/tooltip)

**Назначение:** Контекстная подсказка.

**Урок:** Показывать короткое пояснение при наведении на действие.

**Доказательство:** Наведение Hover me показало tooltip This is a tooltip. Код opacity 0→1, scale .8→1, y 5→0; spring stiffness 300/damping 20/duration .1. Бандл: https://cdn.21st.dev/preetsuthar17/tooltip/default/bundle.1752659404148.html

## [tooltip-08 — @shadcnspace](https://21st.dev/@shadcnspace/components/tooltip-08)

**Назначение:** Подсказки форматирования с горячими клавишами.

**Урок:** Совмещать название команды и сочетание клавиш в подсказке панели редактора.

**Доказательство:** Наведение Bold изменило структуру снимка, но тексты всех четырёх подсказок присутствовали в нём и до наведения; визуальная видимость не подтверждена. Код: opacity .15s, clip-path/x spring duration .4s bounce 0, начальная ветвь duration 0. Бандл: https://cdn.21st.dev/shadcnspace/tooltip-08/default/bundle.1788828189886-f57d8b76-0285-49d4-b6e4-7f23f9a4339e.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
