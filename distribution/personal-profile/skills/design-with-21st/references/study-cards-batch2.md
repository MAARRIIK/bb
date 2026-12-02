# Второе исследование desktop-карточек и дашбордов

2 декабря 2026 года открыты шесть опубликованных демо и выполнено по одному действию. Параметры движения сверены с кодом сборок; визуальная покадровая проверка и лицензии не проводились.

## Card Dashboard Analytic

Карточки ключевых показателей с раскрытием детализации. Клик по метрике может раскрывать связанные данные за отдельные периоды; название и единица измерения должны оставаться видимыми.

В демо https://cdn.21st.dev/admin-pstzxid/card-dashboard-analytic/default/bundle.1794977257239-dba8c2b4-9786-473c-9fe0-a8525cbe0e08.html клик Monthly Revenue открыл STATISTICAL BALANCE с W-1…W-7 и кнопкой закрытия. В коде сетка карточек и индикаторы используют transition-all duration-300; поведение reduced motion и закрытие не проверены. [Карточка](https://21st.dev/@admin-pstzxid/components/card-dashboard-analytic).

## Metrics Board

Переключение временного диапазона показателя SaaS. При смене периода согласованно меняйте число, подпись, сравнение и график.

В демо https://cdn.21st.dev/aadilghani1/metrics-board/default/bundle.1793386612567-47630b88-0222-4cbe-bce4-77e28ef3bff5.html клик 30D заменил last 7 days/+6% на last 30 days/+18% и 1,284. В коде цифры входят/выходят по вертикали на 18px за 260 мс; сегменты графика получают ступенчатые задержки из базовых 50 мс. CSS содержит reduced-motion; он отдельно не проверялся. [Карточка](https://21st.dev/@aadilghani1/components/metrics-board).

## Fernly Project Dashboard

Рабочая панель проектов с метриками и недельной аналитикой. Различайте выполненные и запланированные дни, позволяя выбрать день для точного значения.

В демо https://cdn.21st.dev/codeandchill/fernly-project-dashboard/default/bundle.1795714062931-9a5a6b75-bfd5-41fa-a9ed-92dde4bda882.html клик Wednesday изменил выбранный столбец и показатель с 74% на 96%. Код задаёт отдельным кнопкам spring stiffness 260, damping 26, mass 0.6 и общему CSS reduced-motion отключение анимации; привязка spring к выбранному столбцу не установлена, сам reduced-motion не проверен. [Карточка](https://21st.dev/@codeandchill/components/fernly-project-dashboard).

## Stats Cards with Links

Ряд одинаковых карточек KPI с ссылкой на подробности. Одинаковый порядок названия, изменения, значения и действия облегчает сравнение; ссылка должна вести к реальному отчёту.

В демо https://cdn.21st.dev/larsen66/stats-cards-with-links/default/bundle.1753307424371.html показаны MRR, Users и User growth; клик View more сохранил тот же экран, href равен #. В коде ссылки hover меняет цвет, явной длительности анимации компонента не найдено; визуальное движение и доступность не проверялись. [Карточка](https://21st.dev/@ephraimduncan/components/stats-cards-with-links).

## Creator Dashboard

Аналитика продукта: показатели, график, воронка и источники. Сделайте карточку метрики управляющим элементом графика и явно показывайте выбранный показатель и период сравнения.

В демо https://cdn.21st.dev/aashirzayd/creator-dashboard/default/bundle.1795286257258-641e7880-28cf-410a-a883-06e91e98e233.html клик Installs сделал кнопку pressed и сменил заголовок Views over time на Installs over time. Код задаёт полосе прогресса переход ширины 700 мс, сегменту диаграммы изменение толщины 150 мс и reduced-motion 1 мс; движение именно при смене метрики и reduced-motion не измерены. [Карточка](https://21st.dev/@aashirzayd/components/creator-dashboard).

## Serf Dashboard

Сводные метрики и аналитика с фильтрами и таблицей. Выбор карточки может менять график, сохраняя сравнение с прошлым периодом и понятную подпись единиц.

В демо https://cdn.21st.dev/anark17r/serf-dashboard/default/bundle.1795106810199-54467632-3df0-4518-8318-6800ff66b4ae.html клик Works missed сменил заголовок и шкалу графика с Works rendered на Works missed, сохранив сравнение двух лет. Код задаёт ширине индикатора .5 с cubic-bezier(.2,.7,.2,1) и снижает CSS-анимации до .01 мс при reduced motion; анимация выбранного графика и reduced motion отдельно не проверены. [Карточка](https://21st.dev/@anark17r/components/serf-dashboard).

