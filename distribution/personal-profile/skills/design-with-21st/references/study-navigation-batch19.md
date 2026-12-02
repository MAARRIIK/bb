# Изучение навигации 21st: девятнадцатая выборка

2 декабря 2026 года: проверены нажатия в desktop-демо и параметры в опубликованных бандлах. Снимки подтверждают состояние, а не визуальное качество анимации; клавиатура и лицензии отдельно не проверены.

## tabs-illustration-vercel

- URL: https://21st.dev/@cult-ui/components/tabs-illustration-vercel
- Назначение: Иллюстрированный выбор генеративной возможности
- Вывод: Короткие категории с описаниями и иллюстрацией объясняют различия между возможностями.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/cult-ui/tabs-illustration-vercel/default/bundle.1790887391347-5a97deb5-407f-4214-b03d-638980efebcc.html: Image получает фокус, иллюстрация меняется; selected в снимке не подтверждён. Код: цвет названия 200 мс, трек и бейдж 200 мс; автопереключение 6 с. Плавность и reduced motion не проверены.

## tabs

- URL: https://21st.dev/@ddoemonn/components/tabs
- Назначение: Вкладки рабочего пространства
- Вывод: Направление смены панели может помогать восприятию соседних разделов.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/ddoemonn/tabs/default/bundle.1785481008418-b96e1b9f-8a02-45e4-923b-f2c6f809ce39.html: Activity выбран, показаны последние события. Код панели opacity и x ±12, spring 460/38 mass 0.8; reduced motion задаёт duration 0. Клавиатура не проверена.

## tabs

- URL: https://21st.dev/@preetsuthar17/components/tabs
- Назначение: Иконки для короткой навигации
- Вывод: Иконка вместе с текстом помогает различать небольшое число разделов.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/preetsuthar17/tabs/default/bundle.1753349063253.html: попытка нажать Settings при обновлении DOM привела к фокусу Home; переключение не подтверждено. Код содержит локальное состояние вкладок; параметры движения не установлены. Клавиатура не проверена.

## tabs

- URL: https://21st.dev/@sean0205/components/tabs
- Назначение: Вкладки профиля и уведомлений
- Вывод: Названия вкладки и её панели должны совпадать по смыслу.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/sean0205/tabs/default/bundle.1752749357400.html: Notifications выбран, но панель содержит Content for Security. Код подтверждает этот текст; параметры движения не установлены. Клавиатура не проверена.

## morphing-island-navbar

- URL: https://21st.dev/@abushaidislam7/components/morphing-island-navbar
- Назначение: Раскрывающееся меню платформы
- Вывод: Группа ссылок с краткими описаниями помогает выбрать продукт в меню.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/abushaidislam7/morphing-island-navbar/default/bundle.1790918149293-5ae51390-3d57-4f9a-9d85-286e4a631e55.html: Platform показывает панель Infrastructure и ссылки. Код панели layout spring stiffness 420 damping 32. Клавиатура и визуальная плавность не проверены.

## tab-navbar

- URL: https://21st.dev/@arihantcodes_1f7b8c4d/components/tab-navbar
- Назначение: Шапка сайта с продуктовым меню и поиском
- Вывод: Продуктовые ссылки и поиск можно разместить рядом с основными разделами.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/tab-navbar/default/bundle.1784832108737-33ca8281-c4d1-4c04-a15f-90b4224a2db9.html: Products expanded, видны Featured Product и Product 1. Код viewport содержит animate-in/out, zoom-in-90 и zoom-out-95; длительность не установлена. Поиск и клавиатура не проверены.
