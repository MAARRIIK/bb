# Изучение навигации 21st: одиннадцатая выборка

2 декабря 2026 года: проверены нажатия в desktop-демо и параметры в опубликованных бандлах. Снимки подтверждают состояние, а не визуальное качество анимации; клавиатура и лицензии отдельно не проверены.

## navigation-bar

- URL: https://21st.dev/@originui/components/navigation-bar
- Назначение: Основная панель ссылок и входа
- Вывод: Короткий набор ссылок и основное действие могут находиться в одной строке.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/larsen66/navigation-bar/default/bundle.1750354774711.html: Features получает фокус, ссылка ведёт на # и переход не подтверждён. Код задаёт hover цвета; точные параметры движения компонента не установлены.

## navigation-menu

- URL: https://21st.dev/@originui/components/navigation-menu
- Назначение: Раскрывающееся меню библиотеки компонентов
- Вывод: Пункты с краткими описаниями помогают выбирать нужный компонент без перехода вслепую.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/larsen66/navigation-menu/default/bundle.1750354086941.html: Components expanded, видны ссылки Alert Dialog и другие. Код viewport содержит animate-in/out, zoom-in-90 и zoom-out-95; длительность не установлена. Клавиатура не проверена.

## navigation-menu-4

- URL: https://21st.dev/@originui/components/navigation-menu-4
- Назначение: Шапка сайта с вложенными категориями
- Вывод: Раскрывающееся меню может содержать ссылки с пояснением и сохранять вход и основное действие в шапке.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/larsen66/navigation-menu-4/default/bundle.1751266024617.html: Features expanded и показывает Components, Documentation, Templates. Код содержит fade, zoom и slide по стороне; точная длительность не установлена. Клавиатура не проверена.

## text-roll-navigation

- URL: https://21st.dev/@reuno-ui/components/text-roll-navigation
- Назначение: Навигация с посимвольным hover-эффектом
- Вывод: Текстовый эффект может добавлять характер короткому меню, но не должен мешать доступному имени ссылки.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/larsen66/text-roll-navigation/default/bundle.1757691549634.html: нажат Components, переход ведёт к 404 в демо. Код: символы двигаются y 0→-100% и 100→0 с задержкой 35 мс на расстояние от центра, easeInOut. Сам hover и reduced motion не проверены.

## scroll-navigation-menu

- URL: https://21st.dev/@spaceboydavey/components/scroll-navigation-menu
- Назначение: Навигация, меняющая форму при прокрутке
- Вывод: Сжатие шапки может высвобождать место для содержимого; управление должно оставаться доступным.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/spaceboydavey/scroll-navigation-menu/default/bundle.1785439165867-e38d4ede-d073-438c-a964-7848b5dde4fe.html: начальная панель и кнопка обнаружены, попытка нажать скрытую кнопку завершилась ошибкой; прокрутка не проверена. Код: после scrollY >100 шапка y -100 и opacity 0 за 300 мс easeInOut, меню spring 300/30. Реальное состояние после прокрутки не подтверждено.

## motion-navigation-menu

- URL: https://21st.dev/@unlumen/components/motion-navigation-menu
- Назначение: Меню продукта с контекстной панелью
- Вывод: Крупная ссылка и короткие описания в меню помогают быстро понять доступные действия.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/unlumen/motion-navigation-menu/default/bundle.1784755148866-77928b7e-c32a-40b4-bffd-c7181a0fb5b5.html: Products expanded и показывает Command center, Analytics и другие пункты. Код принимает spring параметры для viewport; значения по умолчанию не установлены. Клавиатура и визуальное движение не проверены.
