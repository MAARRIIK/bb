# Восьмое исследование desktop-графиков

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Ограничения проверки указаны для каждого примера; лицензии не проверялись.

## Sankey Chart

Поток пользователей через этапы. Подписывайте узлы и объёмы потока, чтобы понимать переходы без угадывания ширины.

Демо https://cdn.21st.dev/bklitai/sankey-chart/default/bundle.1790074370838-f8caa372-8e25-4cbe-8e18-29aeb24abe99.html показывает Landing 70, Product 50 и Checkout 35 sessions; клик Landing текст не изменил. В коде одного перехода spring stiffness 300/damping 25; привязка к клику и reduced motion не проверены. [Карточка](https://21st.dev/@bklitai/components/sankey-chart).

## Treemap Chart

Состав выручки по продуктам и тарифам. Показывайте абсолютную сумму и долю сегмента вместе.

В демо https://cdn.21st.dev/amankaushik481/treemap-chart/default/bundle.1795676604905-35d26db7-f6ea-4c53-9f66-aa3360abceee.html сегмент Payments Enterprise подписан $48.2K и 21%; клик дал фокус без текстового изменения. В CSS есть duration 140 мс, связь с выбранным сегментом и reduced motion не проверена. [Карточка](https://21st.dev/@amankaushik481/components/treemap-chart).

## Market Chart

Рыночный ряд с переключением периода. Сохраняйте доступные вкладки диапазона и показывайте выбранный период.

В демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/market-chart/default/bundle.1789978554927-3397008d-f841-4b97-a43d-b836010076c1.html клик 1W установил selected вместо 3M. Код задаёт пульсацию маркера 1.6 с и отслеживает reduced motion; обновление значений и reduced motion не проверены. [Карточка](https://21st.dev/@arihantcodes_1f7b8c4d/components/market-chart).

## Indicator Chart

Аналитический индикатор с выбором периода. Согласуйте выбранный диапазон с данными и ясно подпишите интерпретацию индикатора.

В демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/indicator-chart/default/bundle.1790057166227-748a98d7-27c8-4ca2-bfe6-cdf3d2324de7.html клик 1M установил selected. Код появления столбцов задаёт 420 мс с распределённой задержкой до 300 мс и учитывает reduced motion. Смена данных и reduced motion отдельно не проверены. [Карточка](https://21st.dev/@arihantcodes_1f7b8c4d/components/indicator-chart).

## Pie Chart

Распределение категорий. Дополняйте круговую диаграмму легендой и точными долями.

В демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/pie-chart/default/bundle.1790063533004-dc49c416-b846-4613-9d4d-c1adcd46d2c0.html текстовая легенда содержит Chrome, Safari, Firefox, Edge, Other. Код задаёт общую анимацию графика 220 мс либо 0 при reduced motion. Значения и взаимодействие не проверены. [Карточка](https://21st.dev/@arihantcodes_1f7b8c4d/components/pie-chart).

## Area Chart

Сравнение доходов и расходов по месяцам. Показывайте легенду и единицы двух рядов, давая считывать точные значения.

В демо https://cdn.21st.dev/corr/area-chart/default/bundle.1790168145393-977a6a6a-8f64-43db-bf0e-90766b21b3ed.html видны Revenue, Expenses и месяцы; в коде tooltip по умолчанию использует 200 мс. Hover, значения точек и reduced motion отдельно не проверены. [Карточка](https://21st.dev/@corr/components/area-chart).

