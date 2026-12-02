# Dropdown menus: девятая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [dropdown-menu-01 — shadcnspace](https://21st.dev/@shadcnspace/components/dropdown-menu-01)

**Задача:** Меню учётной записи.  
**Вывод:** Шапка с именем и адресом подтверждает контекст аккаунта перед настройками и выходом.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/shadcnspace/dropdown-menu-01/default/bundle.1787109874567-19c98d77-5cdb-4d9d-bc2b-13b328f7afb0.html: клик на аватар открыл профиль, подписку, счёт, настройки и выход. Код содержит fade, zoom 95% и slide по стороне; длительность не установлена. Действия и reduced motion не проверены.

## [dropdown-menu-03 — shadcnspace](https://21st.dev/@shadcnspace/components/dropdown-menu-03)

**Задача:** Просмотр заявок на совместную работу.  
**Вывод:** Показывайте роль и возраст заявки рядом с каждым запросом и предоставляйте групповые действия.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/shadcnspace/dropdown-menu-03/default/bundle.1787105524107-935d9b4a-afab-402b-abf7-230a7805bb4a.html: клик открыл четыре заявки и Approve All/Reject All. Код: строки исчезают в разные стороны на 80 px за .35 с, spring bounce .2 duration .5 с, появление панели .2 с. Подтверждение заявок и reduced motion не проверены.

## [dropdown-menu-04 — shadcnspace](https://21st.dev/@shadcnspace/components/dropdown-menu-04)

**Задача:** Меню ресурсов редактора.  
**Вывод:** Переходите от общего меню к поиску по категориям ресурсов внутри того же контекста.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/shadcnspace/dropdown-menu-04/default/bundle.1787109752359-90f5ba45-75af-49b4-bcab-d6167cf28506.html: Components открыл поиск и категории Buttons, Forms, Navigation, Cards. Код использует spring bounce .1 duration .38 с и переход панелей с горизонтальным сдвигом и blur. Поиск, выбор ресурса и reduced motion не проверены.

## [animated-staggered-dropdown — uniquesonu](https://21st.dev/@uniquesonu/components/animated-staggered-dropdown)

**Задача:** Раскрытие действий публикации.  
**Вывод:** Последовательное появление строк делает порядок действий заметным, но его следует проверять при повторном открытии и reduced motion.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/uniquesonu/animated-staggered-dropdown/default/bundle.1757619824856.html: после нажатия Post actions opacity строк изменилась с 0 до 1. Код: контейнер scaleY 0→1, строки y -15→0 и staggerChildren .1 с; длительность отдельных переходов явно не задана. Действия, клавиатура и reduced motion не проверены.

## [category-dropdown — syeddhasnainn](https://21st.dev/@syeddhasnainn/components/category-dropdown)

**Задача:** Выбор категории компонентов.  
**Вывод:** Внутренние вкладки позволяют ограничить список большой библиотеки, сохраняя текущий контекст.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/syeddhasnainn/category-dropdown/default/bundle.1792511952193-a053c8f0-abba-47b6-86e1-cebcc94b43bb.html: переключение Conversation на Tools & execution заменило пункты на Tool Call и Tool Approval. Код: контейнер opacity/scale 150 мс, содержимое fade/slide 200 мс, motion-reduce отключает анимацию содержимого. Выбор пункта и reduced motion в браузере не проверены.

## [dropdown — thegridcn](https://21st.dev/@thegridcn/components/dropdown)

**Задача:** Короткое меню аккаунта.  
**Вывод:** Три основных действия аккаунта можно держать в компактном меню у кнопки.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/thegridcn/dropdown/default/bundle.1789977460383-b3fd6407-cbad-40b8-a4f4-feccb45a437c.html: Menu раскрыл Profile, Settings и Log out. Параметры движения конкретного меню в коде не установлены; навигация, клавиатура и reduced motion не проверены.
