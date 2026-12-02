# Четырнадцатое исследование desktop-карточек

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Ограничения проверки указаны для каждого примера; лицензии не проверялись.

## performance-benchmark-card · kavikatiyar

Сравнение с конкурентами. Показывайте абсолютное значение и относительное положение по единой шкале.

Демо https://cdn.21st.dev/kavikatiyar/performance-benchmark-card/default/bundle.1759907015022.html. В демо присутствуют Delivery, Main competitors и Performance benchmark levels. Код маркера задаёт scaleY 0→1 за 500 мс с задержкой 800 мс; выбор и reduced motion не проверены. [Карточка](https://21st.dev/@kavikatiyar/components/performance-benchmark-card).

## activity-heatmap · kuratlielia

Активность по дням. Добавляйте к цветовой шкале подписи диапазонов и управление выделением.

Демо https://cdn.21st.dev/kuratlielia/activity-heatmap/default/bundle.1790970544878-995e39fc-6f2b-40de-bdc9-315ffc51c523.html. Демо сообщает 1,234 contributions за год и содержит пять кнопок выделения диапазонов. В коде tooltip появляется за 150 или 220 мс; reduced motion обработан стилями, отдельно не проверен. [Карточка](https://21st.dev/@kuratlielia/components/activity-heatmap).

## revenue-charts-kpi · uvain

Выручка за выбранный период. Обозначайте период и оставляйте доступной альтернативу точному чтению графика.

Демо https://cdn.21st.dev/uvain/revenue-charts-kpi/default/bundle.1790667019181-592211b0-3aa6-4cb6-9c28-cd62c5494a2b.html. Демо показывает Revenue и выбор 6 или 12 months. В библиотеке Area default 1500 мс ease; смена периода и применение этого значения не проверены. [Карточка](https://21st.dev/@uvain/components/revenue-charts-kpi).

## analytics-bento · romanvasnev

Выручка и сезонность. Связывайте карточку периода с выбранным графиком и явно отмечайте год.

Демо https://cdn.21st.dev/romanvasnev/analytics-bento/default/bundle.1792613985756-20fdc569-e8ad-4502-980f-a20da69c357c.html. В демо клик Monthly установил pressed, клик 2025 установил selected; немедленный снимок содержал переходные отрицательные числа. CSS отключает отдельные переходы при reduced motion; поведение графика и reduced motion отдельно не проверены. [Карточка](https://21st.dev/@romanvasnev/components/analytics-bento).

## stacked-activity · eugeneshilow

Состав активности по дням. Показывайте разложение общего объёма и отмечайте неполные периоды.

Демо https://cdn.21st.dev/eugeneshilow/stacked-activity/default/bundle.1790081103370-f79518f0-08f6-442a-8ac2-bab196ee3c8b.html. В демо Jun 28, 2025 отмечен partial day с Prompt 3.81B, Completion 2.05B и Reasoning 1.37B. CSS отключает анимацию столбцов при reduced motion; длительность движения и hover не проверены. [Карточка](https://21st.dev/@eugeneshilow/components/stacked-activity).

## sales-territory-map · wrapcoders

Территории продаж и менеджеры. Связывайте карту с поиском и списком менеджеров и оставляйте обзор доступным без панели.

Демо https://cdn.21st.dev/wrapcoders/sales-territory-map/default/bundle.1795926275460-980ba02f-f4c9-4db5-b2f0-e07e3761e028.html. В демо клик Toggle region panel скрыл Search seller; карта содержит регионы и список с числом сделок. В коде раскрытие панели height/opacity идёт 200 мс; reduced motion не проверен. [Карточка](https://21st.dev/@wrapcoders/components/sales-territory-map).

