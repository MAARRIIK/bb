# Пятнадцатое исследование desktop-карточек

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Ограничения проверки указаны для каждого примера; лицензии не проверялись.

## usage-meter · aadilghani1

Расход API и стоимость. При увеличении использования обновляйте количество и стоимость вместе.

Демо https://cdn.21st.dev/aadilghani1/usage-meter/default/bundle.1792589453430-1eda6eb8-71c7-4eb8-88c0-5ff6f7d7220f.html. В демо кнопка +1K изменяет отображаемые calls и стоимость; в двух снимках видны 11k/$22 и 13k/$26. Код reduced motion отключает анимацию и ограничивает цветовые переходы 120 мс; сам режим не проверен. [Карточка](https://21st.dev/@aadilghani1/components/usage-meter).

## usage-meter · kuratlielia

Состав использованного и свободного места. Показывайте объём каждой категории и свободный остаток.

Демо https://cdn.21st.dev/kuratlielia/usage-meter/default/bundle.1790970410406-900749b9-0711-4ca5-af48-3c9e087c1bda.html. Демо содержит кнопки Documents 38 GB, Media 22 GB, Backups 14 GB и Free 26 GB. Код смены текста использует 150 мс вход и 100 мс выход; reduced motion отключает переходы сегментов. Клики и reduced motion не проверены. [Карточка](https://21st.dev/@kuratlielia/components/usage-meter).

## project-progress-card · ruixen.ui

Этапы проекта. Укажите текущий шаг и понятное следующее действие.

Демо https://cdn.21st.dev/ruixen.ui/project-progress-card/default/bundle.1760098910792.html. В демо видны Ruvy Project Development и Next Step. Код появления карточки задаёт opacity 0→1, scale .97→1 и stagger 50 мс; действие Next Step и reduced motion не проверены. [Карточка](https://21st.dev/@ruixen.ui/components/project-progress-card).

## task-progress-card · emiralbayrak038

Карточка задач проекта. Размещайте этапы, приоритет и состояние рядом с названием проекта.

Демо https://cdn.21st.dev/emiralbayrak038/task-progress-card/default/bundle.1795787674680-870986f8-6bd7-433f-9d10-079ab0b97f6d.html. Демо содержит Design System, задачи Design Tokens, Color System, Type System, Documentation и метки Urgent/In Progress. Код появления галочки задаёт spring stiffness 500/damping 25; переключение задач и reduced motion не проверены. [Карточка](https://21st.dev/@emiralbayrak038/components/task-progress-card).

## revenue-velocity · daiwiikharihar

Обзор динамики выручки. Подписывайте единицы, оси и данные точек в дополнение к форме графика.

Демо https://cdn.21st.dev/daiwiikharihar/revenue-velocity/default/bundle.1791694064741-0890fc82-ae54-42ab-a310-a81d535cf893.html. Демо показывает Revenue velocity terrain; данные в текстовом снимке не раскрыты. CSS включает motion-reduce transition-none; длительность движения, взаимодействие и reduced motion не проверены. [Карточка](https://21st.dev/@daiwiikharihar/components/revenue-velocity).

## halden-sales-crm · codeandchill

Рабочий обзор продаж CRM. Разделяйте фактические показатели и прогноз, связывая недельный график с выбранным днём.

Демо https://cdn.21st.dev/codeandchill/halden-sales-crm/default/bundle.1795713680448-0bbc6c8c-e6a8-46c8-8f1c-c7be23b305c5.html. В демо клик Mon $2.6k closed установил pressed вместо Thu; Friday–Sunday обозначены forecast. Код CSS при reduced motion ограничивает transition-duration .01 мс, отдельное уведомление использует 400 мс вход и 300 мс выход; режим отдельно не проверен. [Карточка](https://21st.dev/@codeandchill/components/halden-sales-crm).

