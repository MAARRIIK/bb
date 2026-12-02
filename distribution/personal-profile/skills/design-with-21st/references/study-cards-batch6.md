# Шестое исследование desktop-карточек и дашбордов

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Степень проверки и непроверенные действия указаны в каждом примере; лицензии не проверялись.

## Active Donut Metric

Выбор сегмента кольцевой диаграммы и показ точного значения. Связывайте сегмент и легенду с общим активным состоянием и подписью внутри диаграммы.

В демо https://cdn.21st.dev/paceui/tanstack-charts-active-donut-metric/default/bundle.1795754076479-ecc51906-690a-4a26-8ee2-aaeb29ac8c17.html клик Safari показал Active: Safari (28,000 sessions). Код задаёт spring stiffness 170, damping 18, mass 1. Reduced motion и визуальное движение отдельно не проверены. [Карточка](https://21st.dev/@paceui/components/tanstack-charts-active-donut-metric).

## Financial Dashboard

Обзор финансовых операций и быстрых действий. Группируйте частые действия и недавнюю активность; действия должны открывать соответствующий сценарий.

В демо https://cdn.21st.dev/ravikatiyar162/financial-dashboard/default/bundle.1759039352152.html доступны Transfer, Pay, Invest, Cards и карточка Cash Flow; её клик не изменил текстовое состояние. Код анимирует последовательное появление дочерних карточек с интервалом 100 мс, y 15→0 и opacity 0→1. Доступность, reduced motion и действия остальных карточек не проверены. [Карточка](https://21st.dev/@ravikatiyar162/components/financial-dashboard).

## Stocks Dashboard

Таблица активов с раскрытием деталей выбранной строки. Выносите второстепенные показатели в подробности, сохраняя краткую таблицу для сравнения.

В демо https://cdn.21st.dev/moumensoliman/stocks-dashboard-shadcnui/default/bundle.1790077254150-9706c306-0d3c-41f9-bfa5-20f47f7bfed2.html клик View details for Apple открыл диалог AAPL с ценой, изменением и показателями. Код появления строк задаёт 300 мс и задержку index×50 мс; reduced motion отключает transition цвета строки, но сам режим не проверялся. [Карточка](https://21st.dev/@moumensoliman/components/stocks-dashboard-shadcnui).

## Sales Metrics

Сводные показатели продаж и выполнение плана. Сопоставляйте текущие показатели, цель и долю выполнения; давайте диаграммам текстовое описание.

В демо https://cdn.21st.dev/clevision/shadcn-studio-chart-component-01/default/bundle.1795067726791-c44a16e8-aa56-4a79-9f09-1202cf9b5bdf.html видны Sales trend $11,548, Total orders 248 и Sales plan 54%; график имеет текстовую подпись. В библиотечном коде есть значение по умолчанию animationDuration 400 мс для Bar, но привязка к этому графику не установлена. Движение и доступность отдельно не проверены. [Карточка](https://21st.dev/@clevision/components/shadcn-studio-chart-component-01).

## Stats Widget

Компактный недельный KPI с графиком. Подписывайте название метрики рядом с суммой и периодом, иначе показатель нельзя надёжно интерпретировать.

Демо https://cdn.21st.dev/ravikatiyar162/stats-widget/default/bundle.1752921238671.html показывает This Week, $672 и 9%; название метрики в текстовом снимке отсутствует. Код содержит keyframes diagonal-scroll для фона и transition цветов контейнера 300 мс; длительность движения самого графика и reduced motion не проверены. [Карточка](https://21st.dev/@ravikatiyar162/components/stats-widget).

## Neomorphism Metric Card

Карточка выручки с изменением к прошлому месяцу. Выделяйте основное значение и сравнение, обеспечивая читаемость текста и границ на фоне.

Демо https://cdn.21st.dev/arunjdass/neomorphism-metric-card/default/bundle.1786155093970-d53ca664-678b-4dfe-885f-bf3f2963921b.html показывает Total Revenue $124,563 и 13% vs last month. Код задаёт hover scale 1.02 с spring stiffness 300/damping 20; цвета переходят за 300 мс. Визуальный hover и reduced motion не проверены. [Карточка](https://21st.dev/@arunjdass/components/neomorphism-metric-card).

