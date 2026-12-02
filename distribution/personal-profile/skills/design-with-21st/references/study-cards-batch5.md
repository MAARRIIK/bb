# Пятое исследование desktop-карточек и дашбордов

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Степень проверки и непроверенные действия указаны в каждом примере; лицензии не проверялись.

## GeoSales Order Dashboard

Таблица заказов и фильтр по состоянию. Фильтр по статусу должен показывать выбранное состояние и сокращать список, сохраняя поиск и выбор заказов.

В демо https://cdn.21st.dev/wrapcoders/geosales-order-dashboard/default/bundle.1795942476396-56a2a929-3dbe-45b4-a5ce-a8ea205bad2e.html вкладка In transit стала selected и оставила три видимых заказа. В сборке есть общий keyframes pulse, но явных параметров движения самого фильтра не найдено; визуальный переход и reduced motion не проверены. [Карточка](https://21st.dev/@wrapcoders/components/geosales-order-dashboard).

## TraceRocket Reports Dashboard

Карточка производственных этапов с графиком и таблицей поставщиков. Дополняйте сводные статусы точными значениями и возможностью отдельно исследовать точку ряда.

В демо https://cdn.21st.dev/wrapcoders/tracerocket-reports-dashboard/default/bundle.1795927978623-86fc0053-26f9-4df6-991e-28ed97753ccf.html клик Inspect Apr 01 показал 18 units; в карточке также видны пять стадий. В коде присутствуют общие keyframes spin и pulse, специфической анимации точки не установлено; reduced motion не проверен. [Карточка](https://21st.dev/@wrapcoders/components/tracerocket-reports-dashboard).

## Real-time Analytics

Текущий показатель сервера с историей, средним и пиком. Отделяйте текущее значение от среднего и пика и поясняйте источник и частоту обновления.

В демо https://cdn.21st.dev/koustubhayadiyala36/real-time-analytics/default/bundle.1765299824446.html при повторном снимке значение изменилось с 0.0% на 37.8%, число точек на 25. Код генерирует случайные данные раз в секунду и сохраняет до 30 точек; линия рисуется за 2 с, точка пульсирует с периодом 2 с. Reduced motion отдельно не проверен; данные демонстрационные. [Карточка](https://21st.dev/@koustubhayadiyala36/components/real-time-analytics).

## Inline Analytics Table

Сравнение продаж и выручки по регионам. Выравнивайте итоги под соответствующим столбцом и показывайте единицы, чтобы не путать сумму с количеством.

В демо https://cdn.21st.dev/ruixen.ui/inline-analytics-table/default/bundle.1757839975232.html пять регионов с продажами, выручкой, ростом и мини-графиком; строка Total содержит $90,000 во второй ячейке под Sales, хотя значения выручки находятся в следующем столбце. В коде явной анимации таблицы не найдено; hover и доступность не проверялись. [Карточка](https://21st.dev/@ruixen.ui/components/inline-analytics-table).

## Analytics Bento

Бюджет и недельный график в компактной карточке. Сводное значение и недельный ряд полезно размещать рядом; поясняйте формат валюты и период изменения.

В демо https://cdn.21st.dev/jatin-yadav05/analytics-bento/default/bundle.1765553239651.html видны Budget $30.739, изменение +$317 и дни Sun–Sat. Интерактивных элементов снимок не выявил. Код содержит общие CSS transition на 150–300 мс, но связь с графиком не установлена; движение и смысл формата суммы не проверены. [Карточка](https://21st.dev/@jatin-yadav05/components/analytics-bento).

## Animated Dashboard Card

Сводка выплат с разбивкой и действием. Общую сумму и составляющие удобно показывать вместе; кнопка подробностей должна вести к содержательному действию.

В демо https://cdn.21st.dev/isaiahbjork/animated-dashboard-card/default/bundle.1757772368178.html Total $2,125 состоит из Bonuses $1,250 и Incentives $875; после клика More Details видимое текстовое состояние не изменилось. Код кнопки задаёт задержку входа 1.1 с и scale 1.02 при hover / .98 при нажатии; длительность не задана явно. Визуальный hover и reduced motion не проверены. [Карточка](https://21st.dev/@isaiahbjork/components/animated-dashboard-card).

