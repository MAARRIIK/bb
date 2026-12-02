# Формы: четвёртая партия

Проверка 2 декабря 2026: шесть новых живых состояний проверены в headless-демо. У первых пяти связаны состояния с кодом анимации; последнее поле остаётся кандидатом. У двух меню длительность не установлена. Плавность визуально и reduced motion не проверялись.

## ai-input-with-search

- Каталог: https://21st.dev/@kokonutd/components/ai-input-with-search
- Назначение: Поле чата с переключателем поиска
- Вывод: Режим поиска можно показать компактной раскрывающейся подписью рядом с иконкой; при скрытии подписи контролу нужно доступное имя.
- Основание и ограничения: Демо https://cdn.21st.dev/bundled/1456.html: нажатие Search через 500мс скрыло текст кнопки. Код: ширина подписи 0→auto и opacity 0→1 за .2с; иконка spring stiffness 260 damping 25, вращение 0↔180° и scale 1↔1.1. После скрытия snapshot показывает безымянную кнопку. Плавность глазами и reduced motion не проверены.

## command-search-input

- Каталог: https://21st.dev/@pedro21062014/components/command-search-input
- Назначение: Компактное поле поиска документации
- Вывод: Небольшое смещение и усиление контура при фокусе дают обратную связь без изменения расположения соседей.
- Основание и ограничения: Демо https://cdn.21st.dev/pedro21062014/command-search-input/default/bundle.1795393031666-34ca91b0-c5f7-480f-9b67-8d5e2b999108.html: поле получило фокус и текст api. Код: transition-all duration-200, focus-within translateY −0.5 spacing-unit, иконка scale 1.05 и меняет цвет. Snapshot не показывает промежуточную геометрию; reduced motion не проверен.

## category-search-input

- Каталог: https://21st.dev/@sean0205/components/category-search-input
- Назначение: Поиск товаров с фильтром категории
- Вывод: Раскрытие категории рядом со строкой поиска сохраняет контекст запроса.
- Основание и ограничения: Демо https://cdn.21st.dev/sean0205/category-search-input/default/bundle.1790119427062-c5b4ef8e-9dd7-4e0a-a524-3475e6623a5c.html: Category открыло меню Electronics, Clothing, Home. Код menu content: animate-in/out, fade 0, zoom 95%, slide от стороны. Конкретную длительность не установили; плавность глазами, закрытие и reduced motion не проверены.

## company-search-input-group

- Каталог: https://21st.dev/@sean0205/components/company-search-input-group
- Назначение: Поиск компаний с выбором региона
- Вывод: Региональный фильтр и очистка поиска располагаются внутри группы, не разрывая задачу.
- Основание и ограничения: Демо https://cdn.21st.dev/sean0205/company-search-input-group/default/bundle.1790139376808-efc1cbeb-9c4f-473d-8317-b8566d2e84a1.html: Select region открыло Global, United States, Europe, APAC. Код menu content: animate-in/out, fade 0, zoom 95%, slide от стороны. Длительность и reduced motion не установлены; визуальная плавность не проверялась.

## chat-search

- Каталог: https://21st.dev/@aadixc0de/components/chat-search
- Назначение: Поиск по истории чатов с фильтром автора
- Вывод: При выборе области поиска одновременно обновлять видимые результаты и число совпадений; состояние фильтра выделять цветом.
- Основание и ограничения: Демо https://cdn.21st.dev/aadixc0de/chat-search/default/bundle.1794447862423-a140182e-475c-4b65-aad9-2a2dfd331614.html: выбор Your messages изменил число результатов с 4 на 2. Код кнопки фильтра: transition background-color,color duration 150мс с --chatcn-ease-standard; список результатов на анимацию не проверен. Плавность глазами и reduced motion не проверены.

## search-input-group

- Каталог: https://21st.dev/@sean0205/components/search-input-group
- Назначение: Поле поиска компонентов с иконкой
- Вывод: Подпись поля остаётся видимой при вводе, а иконка занимает отдельное место внутри группы.
- Основание и ограничения: Демо https://cdn.21st.dev/sean0205/search-input-group/default/bundle.1790128104928-e64d8f75-7a2f-425a-9d8e-f1c213cd8ecc.html: фокус и ввод button подтверждены snapshot. Код бандла проверен, но параметры анимации именно этого поля не установлены; кандидат, не засчитывать как изученную анимацию.

