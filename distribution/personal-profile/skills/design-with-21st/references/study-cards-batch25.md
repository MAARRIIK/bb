# Двадцать пятое исследование desktop-графиков

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Движение проверено измерением SVG при загрузке; ограничения указаны по каждому примеру, лицензии не проверялись.

## tanstack-charts-composed-chart

Несколько рядов и типов графика на общей оси. Различайте форму каждого ряда и его единицы.

Демо https://cdn.21st.dev/paceui/tanstack-charts-composed-chart/default/bundle.1795736082303-624084b0-c643-4541-8d3d-0081d4ea3295.html. Демо объединяет область температуры, столбцы осадков, линию и точки. При загрузке измерена высота одного SVG rect: 0→103.62→113.463 за 0, 200 и 700 мс. Код задаёт spring stiffness 170/damping 18/mass 1; reduced motion не проверен. [Карточка](https://21st.dev/@paceui/components/tanstack-charts-composed-chart).

## tanstack-charts-connected-scatter

Связанная траектория двух величин. Подписывайте направление времени и единицы обеих осей.

Демо https://cdn.21st.dev/paceui/tanstack-charts-connected-scatter/default/bundle.1795765900971-31f329ae-11ca-48ee-a5d9-c8235b98c769.html. Демо показывает miles driven per person и cost of gasoline за 1980–2020. Измерение SVG через 0, 200 и 700 мс не выявило изменения; код задаёт spring 170/18/1, reduced motion не проверен. [Карточка](https://21st.dev/@paceui/components/tanstack-charts-connected-scatter).

## tanstack-charts-difference-chart

Отклонение от базового ряда. Различайте положительное и отрицательное отклонение и подписывайте базу.

Демо https://cdn.21st.dev/paceui/tanstack-charts-difference-chart/default/bundle.1795781343363-5f033388-f59f-4c0c-8602-3e82b979efb9.html. Демо показывает цену относительно среднего с зелёной и красной областями. Измерение SVG через 0, 200 и 700 мс изменений не выявило; код задаёт spring 170/18/1, reduced motion не проверен. [Карточка](https://21st.dev/@paceui/components/tanstack-charts-difference-chart).

## tanstack-charts-boxplot

Сравнение распределений. Поясняйте медиану, квартильный диапазон и выбросы.

Демо https://cdn.21st.dev/paceui/tanstack-charts-boxplot/default/bundle.1795714326309-cbf0d680-6eef-4749-befc-6e6f7c8518d4.html. Демо сравнивает пять испытаний и выделяет trial 2 как наиболее стабильный. При загрузке высота SVG rect изменилась 0→30.231→34.697 за 0, 200 и 700 мс. Код задаёт spring 170/18/1; reduced motion не проверен. [Карточка](https://21st.dev/@paceui/components/tanstack-charts-boxplot).

## tanstack-charts-comparative-radar

Сравнение продуктов по характеристикам. Подписывайте шкалу и оси, дополняя диаграмму точными значениями.

Демо https://cdn.21st.dev/paceui/tanstack-charts-comparative-radar/default/bundle.1795796046138-8374086d-26c2-4bf8-90ce-3e5f851dab56.html. Демо сравнивает продукты по Speed, Reliability, Security, Scalability и Usability. Измерение SVG через 0, 200 и 700 мс изменений не выявило; код задаёт spring 170/18/1, reduced motion не проверен. [Карточка](https://21st.dev/@paceui/components/tanstack-charts-comparative-radar).

## tanstack-charts-area-stack-expanded

Доли выручки по сегментам. Явно показывайте, что шкала нормирована до 100%.

Демо https://cdn.21st.dev/paceui/tanstack-charts-area-stack-expanded/default/bundle.1795700223455-789e4124-b373-4d5f-896d-325aea1b6dfd.html. Демо показывает относительные доли Enterprise и SMB за Jan–Jun на шкале 0–1. Измерение SVG через 0, 200 и 700 мс изменений не выявило; код задаёт spring 170/18/1, reduced motion не проверен. [Карточка](https://21st.dev/@paceui/components/tanstack-charts-area-stack-expanded).

