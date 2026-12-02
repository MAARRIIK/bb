# Изучение навигации 21st: шестая выборка

2 декабря 2026 года: проверены нажатия в desktop-демо и параметры в опубликованных бандлах. Снимки подтверждают состояние, а не визуальное качество анимации; клавиатура и лицензии отдельно не проверены.

## tabs-08

- URL: https://21st.dev/@felipemenezes098/components/tabs-08
- Назначение: Переключение вида данных по иконкам
- Вывод: Для компактных иконок нужны доступные имена; выбранное представление связано с отдельной панелью.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/felipemenezes098/tabs-08/default/bundle.1787134121665-10e89761-f164-4b38-8e54-d2b9a5d6fd34.html: List view выбран, появилась панель со списком. Код: aria-label у каждого вида, transition-all, CSS default 150 мс cubic-bezier(.4,0,.2,1). Визуальная плавность и клавиатура не проверены.

## tabs-10

- URL: https://21st.dev/@felipemenezes098/components/tabs-10
- Назначение: Навигация по этапам Design, Build, Ship
- Вывод: Вертикально расположенные иконка и подпись позволяют различать короткие этапы без сокращений.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/felipemenezes098/tabs-10/default/bundle.1787135489071-49610a7a-564c-4fe5-bc10-45ca4474fa4d.html: Ship выбран и показана его панель. Код: индикатор after использует transition-opacity с CSS default 150 мс cubic-bezier(.4,0,.2,1). Содержимое панели в семантическом снимке не описано; плавность не проверялась.

## tabs

- URL: https://21st.dev/@fuma-nama/components/tabs
- Назначение: Переключение примеров по языку программирования
- Вывод: Подпись языка и привязанная панель помогают сравнивать примеры, не занимая место всеми вариантами сразу.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/bundled/1308.html: Rust выбран и панель показывает Hello World from Rust. Код: transition-colors и активная нижняя граница; CSS transition 150 мс cubic-bezier(.4,0,.2,1). Клавиатура и содержимое реальных примеров не проверены.

## indevui-tabs

- URL: https://21st.dev/@ln-dev7/components/indevui-tabs
- Назначение: Вкладки настройки аккаунта с отключённым пунктом
- Вывод: Явные подписи с иконками и отключённое состояние позволяют показать структуру настроек и недоступный раздел.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/larsen66/indevui-tabs/default/bundle.1749320525421.html: Billing выбран и отображает Billing Details; Logs disabled. Код: transition color/box-shadow с CSS default 150 мс cubic-bezier(.4,0,.2,1). Клавиатура и действия внутри панели не проверены.

## simple-tabs-with-underline-and-bold-font

- URL: https://21st.dev/@k3menn/components/simple-tabs-with-underline-and-bold-font
- Назначение: Простые вкладки с нижним индикатором
- Вывод: Подчёркивание и подписи дают компактную навигацию при общем пространстве содержимого.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/bundled/1252.html: Tab 2 выбран, показан Content for Tab 2. Код: активное состояние включает after:bg-primary; общий trigger transition-all 150 мс cubic-bezier(.4,0,.2,1). Непрерывное перемещение индикатора кодом этого демо не подтверждено.

## soft-tabs

- URL: https://21st.dev/@louisstudios/components/soft-tabs
- Назначение: Декоративная навигация с иконками и подписями
- Вывод: Название остаётся доступным на кнопке и при выборе другой категории; сложный эффект требует проверки производительности и снижения движения.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/louisstudios/soft-tabs/default/bundle.1794471422433-1c729fa9-41bd-47e9-86df-e00342c6c31e.html: places выбран вместо memories. Код: canvas с requestAnimationFrame и проверка prefers-reduced-motion; focus ring opacity 180 мс ease. Длительность собственно переключения, визуальная плавность и действие reduced motion не установлены.
