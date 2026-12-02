# Седьмое исследование desktop-графиков

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Степень проверки и непроверенные действия указаны в каждом примере; лицензии не проверялись.

## Anomaly Chart

Временной ряд с ожидаемым диапазоном и аномалиями. Показывайте фактический ряд вместе с диапазоном нормы и количеством выходов за пределы.

В демо https://cdn.21st.dev/astralyxdev/anomaly-chart/default/bundle.1791270995950-917db7c0-4d30-497a-b935-dd7a96fc322e.html фигура подписана Observed, Expected range, 2 anomalies и имеет временные отметки. Код содержит motion-safe длительности 200–300 мс и motion-reduce transition-none, но связь с отрисовкой ряда не установлена; взаимодействие и reduced motion не проверены. [Карточка](https://21st.dev/@astralyxdev/components/anomaly-chart).

## Bar Race Chart

Изменение рейтинга показателей во времени. Для автоматически движущегося сравнения нужны пауза, шаги и возможность вернуться к началу.

В демо https://cdn.21st.dev/dhxwhy/bar-race-chart/default/bundle.1791683516874-73b8b8b8-3425-4d56-b113-66153ef83b23.html клик Pause изменил кнопку на Play; доступны переход по месяцам, ползунок и Replay. Код отслеживает prefers-reduced-motion; точная длительность движения столбцов и работа reduced motion отдельно не проверены. [Карточка](https://21st.dev/@dhxwhy/components/bar-race-chart).

## Portfolio Chart

Изменение портфеля, базы и просадки за выбранный период. Предлагайте выбор периода и табличные значения рядом с графиком для точного сравнения.

В демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/portfolio-chart/default/bundle.1790087416098-18a6fd6a-e1bb-4977-9799-7484fdb71779.html клик 1W сменил диапазон на Aug 15–21 и показал таблицу value, basis и drawdown. Код рисует линию за 900 мс и проявляет область просадки за 620 мс с задержкой 120 мс; reduced motion учтён в коде, отдельно не проверен. [Карточка](https://21st.dev/@arihantcodes_1f7b8c4d/components/portfolio-chart).

## Bar Chart

Сравнение двух рядов по месяцам. Дополняйте столбцы легендой, шкалой и доступным способом получить точное значение.

Демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/bar-chart/default/bundle.1789989062756-dade879e-94a2-4180-802c-2ee43d393b88.html показывает легенду Desktop/Mobile и оси Jan–Dec, 0–340. Код общего chart motion задаёт 220 мс либо 0 при reduced motion. Состояние наведения, точные значения и reduced motion не проверены. [Карточка](https://21st.dev/@arihantcodes_1f7b8c4d/components/bar-chart).

## Radial Chart

Распределение по категориям в круговой диаграмме. Легенда должна связывать цвет с категорией, а точные доли быть доступны без угадывания угла.

Демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/radial-chart/default/bundle.1790026226341-f4a1ff63-456c-429d-90d1-82f56761ea03.html показывает категории Chrome, Safari, Firefox, Edge и Other. Код задаёт графику animationDuration 220 мс либо 0 при reduced motion. Значения и взаимодействие в снимке не представлены; reduced motion отдельно не проверен. [Карточка](https://21st.dev/@arihantcodes_1f7b8c4d/components/radial-chart).

## Scatter Chart

Сопоставление двух числовых переменных. Для точечной диаграммы явно называйте переменные, единицы и способ получить значение точки.

В демо https://cdn.21st.dev/heygaia/scatter-chart/default/bundle.1790046795435-7f42e963-abfb-4231-b104-41de5d834dc8.html текстовый снимок содержит Correlation и Relationship between two numeric variables без названий осей. В библиотечном коде Scatter имеет default animationDuration 400 мс linear; применение этого значения к демо не установлено. Значения точек и reduced motion не проверены. [Карточка](https://21st.dev/@heygaia/components/scatter-chart).

