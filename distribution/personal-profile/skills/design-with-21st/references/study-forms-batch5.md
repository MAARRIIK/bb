# Формы: пятая партия

Проверка 2 декабря 2026: шесть новых живых состояний проверены в headless-демо. У первых четырёх найдены соответствующие переходы в опубликованных бандлах; последние два остаются кандидатами. Визуальная плавность и reduced motion не проверялись.

## status-dropdown-select

- Каталог: https://21st.dev/@dhxwhy/components/status-dropdown-select
- Назначение: Выбор статуса, приоритета и исполнителя
- Вывод: Компактное меню статуса с группами и горячими клавишами можно открывать коротким масштабированием; наличие фокуса и доступного состояния важнее декоративного движения.
- Основание и ограничения: Демо https://cdn.21st.dev/dhxwhy/status-dropdown-select/default/bundle.1794138559998-737b6c92-54d6-4c6b-b3da-148f4a334b0e.html: клик Status раскрыл сгруппированный listbox. Код: Web Animations opacity 0→1 и scale .96→1 за 160мс cubic-bezier(.22,1,.36,1); закрытие opacity 1→0 scale 1→.98 за 120 или 240мс. Плавность глазами, быстрое закрытие и reduced motion не проверены.

## language-selector-dropdown

- Каталог: https://21st.dev/@samsiavoshian2009/components/language-selector-dropdown
- Назначение: Выбор языка интерфейса
- Вывод: Подписи языков на их собственных языках облегчают поиск; лёгкое появление обозначает новый слой.
- Основание и ограничения: Демо https://cdn.21st.dev/samsiavoshian2009/language-selector-dropdown/default/bundle.1757804006655.html: клик English показал 13 вариантов. В бандле animate-fade-in: opacity 0→1, translateY −2→0px за 150мс ease-out. Визуальная плавность, клавиатура и reduced motion не проверены.

## smooth-dropdown

- Каталог: https://21st.dev/@0xUrvish/components/smooth-dropdown
- Назначение: Компактное раскрывающееся меню действий
- Вывод: Оболочка может расширяться первой, а пункты появляться с небольшим сдвигом и последовательной задержкой; проверить клавиатуру, так как триггер здесь generic.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/smooth-dropdown/demos/default/bundle.1773274491397.html: клик раскрыл Profile, Projects и другие пункты. Код: контейнер 40→220px spring stiffness 380 damping 34 mass .8; пункты opacity 0→1, x 8→0 за .15с с задержкой .06+индекс×.02с; easing [.23,1,.32,1]. Snapshot не показывает промежуточную геометрию, reduced motion и клавиатура не проверены.

## model-selector

- Каталог: https://21st.dev/@Alwurts/components/model-selector
- Назначение: Выбор модели для AI-задачи
- Вывод: Список моделей с иконками провайдеров помогает различать похожие имена; контролу требуется доступная подпись.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/model-selector/default/bundle.1750560338576.html: combobox раскрыл listbox из шести моделей. Код select content содержит animate-in/out, fade 0, zoom 95% и slide по стороне; длительность не установлена. Snapshot показывает combobox без имени; плавность и reduced motion не проверены.

## mic-selector

- Каталог: https://21st.dev/@aadixc0de/components/mic-selector
- Назначение: Выбор микрофона
- Вывод: Показывать выбранное устройство и radio-состояние в списке; в демо автономный цикл может менять состояние независимо от пользователя.
- Основание и ограничения: Демо https://cdn.21st.dev/aadixc0de/mic-selector/default/bundle.1794607202524-b0ee889b-ef2f-4631-9a98-2502411acce1.html: после клика раскрылось меню устройств с выбранным USB microphone; демо содержит автоматическую последовательность. Код просмотрен, параметры перехода именно меню не установлены; кандидат, не засчитывать анимацию.

## multiple-selector

- Каталог: https://21st.dev/@arihantcodes_1f7b8c4d/components/multiple-selector
- Назначение: Выбор нескольких технологий
- Вывод: Поиск по списку и отключённые варианты показывают доступность выбора до его совершения.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/multiple-selector/default/bundle.1754083842473.html: фокус combobox показал Suggestions с React, Vue и другими, Ember и Gatsby отключены. Код бандла просмотрен, параметры анимации именно списка не установлены; кандидат, не засчитывать анимацию.

