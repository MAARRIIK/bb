# Третье исследование desktop-карточек и дашбордов

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Ограничения проверки указаны для каждого примера; лицензии не проверялись.

## Bento Dashboard

Обзор трафика, здоровья и загрузки системы. Разделяйте показатели здоровья и ресурсы на отдельные карточки с понятными названиями и значениями.

В демо https://cdn.21st.dev/daiwiikharihar17147/bento-dashboard/default/bundle.1767862659777.html доступны Weekly Traffic, System Health и System Load; клик SPEED не изменил текстовое состояние. По коду текст внутри круговой диаграммы входит с y=20 и opacity 0 через spring stiffness 300/damping 20; hover, reduced motion и клавиатура не проверены. [Карточка](https://21st.dev/@daiwiikharihar/components/bento-dashboard).

## Stats Chart Tabs

Выручка по периоду с выбором типа графика. Показывайте выбранный период и сравнение рядом с выручкой; при переходах синхронизируйте график и итог.

В демо https://cdn.21st.dev/infiniterraetincelle/stats-chart-tabs/default/bundle.1795805607353-670aa438-0986-4576-82c0-240ed6760cd8.html клик Week переключил выбранную вкладку и описание на $48,280 и 8.2%. В немедленном снимке значение ещё находилось в переходном состоянии. В коде смена панели графика использует 280 мс и смещение 6 px, при reduced motion длительность 0. Конечную синхронизацию и reduced motion отдельно не проверяли. [Карточка](https://21st.dev/@infiniterraetincelle/components/stats-chart-tabs).

## Cohort Chart

Удержание пользователей по когортам и месяцам. Дополняйте цвет ячейки числом и давайте точный процент с размером исходной когорты.

В демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/cohort-chart/default/bundle.1790146105044-d1e5c647-97f1-44ca-a1d4-baedf1e18ced.html клик ячейки Sep 2025 Month 1 показал 60.8% of 674 retained. Код проявляет ячейки за 300 мс с задержкой min(column×22+row×12,520) мс и меняет opacity за 140 мс; reduced motion отключает эти эффекты по коду, но отдельно не проверен. [Карточка](https://21st.dev/@arihantcodes_1f7b8c4d/components/cohort-chart).

## Funnel Chart

Пять этапов продаж от посетителей до закрытых сделок. Показывайте абсолютное значение и долю рядом с каждым этапом, поясняя базу процентов.

В демо https://cdn.21st.dev/lyanchouss/funnel-chart/default/bundle.1772649671445.html отображены Visitors 12.4k/100%, Leads 6.8k/55%, Qualified 3.2k/26%, Proposals 1.5k/12%, Closed 620/5%; после клика Qualified текст не изменился. Код задаёт подписи появление за 350 мс с задержкой и сегментам spring stiffness 300/damping 24; hover и reduced motion отдельно не проверены. [Карточка](https://21st.dev/@bklitai/components/funnel-chart).

## Animated Card Chart

Декоративная карточка с мини-графиком и показателями. Анимацию при наведении стоит использовать как дополнение: смысл показателей и их единицы должны читаться без движения.

В демо https://cdn.21st.dev/larsen66/animated-card-chart/default/bundle.1754501947992.html видны Random Data Visualization и +15,2%/+18,7%; точные оси и единицы в текстовом состоянии отсутствуют. Код задаёт появление слоя и изменение столбцов при hover за 500 мс, масштаб графика до 1.5. Визуальный hover и reduced motion не подтверждены. [Карточка](https://21st.dev/@badtzx0/components/animated-card-chart).

## Adjustable Glass Dashboard

Финансовый обзор с графиком и настройкой оформления. Смена периода должна иметь очевидное выбранное состояние и сопровождаться подписанными данными.

В демо https://cdn.21st.dev/troyjlorents-gh/adjustable-glass-dashboard/default/bundle.1793945722449-10a4985d-fea7-4d84-89a3-13fe3849845d.html клик Week перенёс pressed с Month на Week. Код появления блоков: y 12 px, opacity .45→1, blur 3→0 px за 480 мс, stagger 45 мс, power3.out; запуск ограничен no-preference. Обновление значений графика и reduced motion не проверено. [Карточка](https://21st.dev/@automateflows/components/adjustable-glass-dashboard).

