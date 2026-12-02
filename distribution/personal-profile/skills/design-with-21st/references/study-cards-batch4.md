# Четвёртое исследование desktop-карточек и дашбордов

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Степень проверки и непроверенные действия указаны в каждом примере; лицензии не проверялись.

## Metric Switcher Trend Chart

Выбор метрики, периода и таблицы значений. Кнопки показателей могут управлять общим графиком; таблица рядом даёт альтернативный способ чтения.

В демо https://cdn.21st.dev/wrapcoders/metric-switcher-trend-chart-demo/default/bundle.1795928341669-d8f444fe-b816-4faf-98b6-1a96bad83d21.html выбрана Revenue, затем View as table переключилась на Hide table с expanded. В компоненте явной длительности анимации смены графика не найдено; визуальная проверка движения и экспорт не проводились. [Карточка](https://21st.dev/@wrapcoders/components/metric-switcher-trend-chart-demo).

## Usage Dashboard

Использование лимитов SaaS за месяц. Показывайте объём и лимит вместе, а превышение оставляйте видимым числом, даже если индикатор ограничен шкалой.

Демо https://cdn.21st.dev/hirael/usage-dashboard/default/bundle.1790322364201-dbcf7395-7496-4c98-9334-5a70ad43569d.html показывает API 82k/100k, Storage 46/50 GB, Seats 18/25 и Email sends 5.2k/5k. Код задаёт переход ширины полосы 300 мс и появление блока 500 мс; motion-reduce отключает анимацию появления. Интерактивность и reduced motion отдельно не проверены. [Карточка](https://21st.dev/@mohammadshehadeh/components/usage-dashboard).

## Admin Dashboard Cards

Сводные KPI, категории продаж и операции магазина. Сохраняйте одинаковые единицы в метриках и пересчитывайте их вместе при смене валюты.

В демо https://cdn.21st.dev/wrapcoders/admin-dashboard-cards/default/bundle.1795706515859-e601fa37-920d-455e-90ec-5b25a75fd4bc.html клик EUR изменил Total Revenue с $411.3K на €378.4K. В коде полосы продаж используют transition ширины 500 мс; анимация пересчёта валюты и reduced motion не проверены. [Карточка](https://21st.dev/@wrapcoders/components/admin-dashboard-cards).

## Conversion Stats Card

Карточка распределения с сегментной полосой. Подписывайте смысл чисел и базу процентов: из одного вида нельзя вывести определение конверсии.

В демо https://cdn.21st.dev/lavikatiyar/conversion-stats-card/default/bundle.1758821906987.html показаны Visitor 12,565 и Product sales 1,421, доли 75.3% и 24.7%; после клика View details состояние не изменилось. Код анимирует ширину сегмента от 0 за 800 мс easeInOut с задержкой по индексу 200 мс; reduced motion и согласованность метрик не проверены. [Карточка](https://21st.dev/@lavikatiyar/components/conversion-stats-card).

## Progress Metric Card

Заказы с выбором периода и формы графика. Дайте переключить форму графика, сохраняя значение, диапазон и экстремумы в одном контексте.

В демо https://cdn.21st.dev/makviesainte/progress-metric-card/default/bundle.1782062854407.html клик Bar view изменил pressed, а Past 30 days раскрыл listbox с 7, 14 и 30 днями. Стрелка раскрытия в коде вращается за 200 мс; анимация графика и изменение диапазона отдельно не проверены. [Карточка](https://21st.dev/@makviesainte/components/progress-metric-card).

## Kestrel Marketing Dashboard

Маркетинговый обзор с графиком тенденций и лидами. Связывайте временные ряды с таблицей, отдельными переключателями рядов и списком лидов для дальнейшей работы.

В демо https://cdn.21st.dev/codeandchill/kestrel-marketing-dashboard/default/bundle.1795713797329-28a91794-626a-46f9-8631-456cc9f964dd.html кнопка Table после клика получила pressed; рядом доступны Visitors, ROI и Conversions и вкладки лидов. В коде отдельное уведомление появляется за 400 мс и уходит за 200 мс; CSS reduced motion устанавливает нулевую длительность. Содержание таблицы, анимация графика и reduced motion не проверены. [Карточка](https://21st.dev/@codeandchill/components/kestrel-marketing-dashboard).

