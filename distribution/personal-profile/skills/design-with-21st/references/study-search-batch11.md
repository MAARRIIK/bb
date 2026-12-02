# Search: одиннадцатая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [search-with-category — ruixen.ui](https://21st.dev/@ruixen.ui/components/search-with-category)

**Задача:** Поиск с областью поиска.  
**Вывод:** Рядом с полем размещайте явный выбор категории, чтобы ограничить область запроса.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ruixen.ui/search-with-category/default/bundle.1756181628618.html: выбор Docs обновил категорию в триггере. Код меню содержит fade, zoom 95% и slide по стороне; длительность не установлена. Фактический поиск и reduced motion не проверены.

## [company-search-input-group — sean0205](https://21st.dev/@sean0205/components/company-search-input-group)

**Задача:** Поиск компаний по региону.  
**Вывод:** Область поиска показывайте в том же поле, чтобы пользователь видел действующий фильтр.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/company-search-input-group/default/bundle.1790139376808-efc1cbeb-9c4f-473d-8317-b8566d2e84a1.html: выбор Europe сменил Global на Europe. Код меню содержит fade, zoom 95% и slide по стороне; длительность не установлена. Фильтрация и reduced motion не проверены.

## [search-input-group — sean0205](https://21st.dev/@sean0205/components/search-input-group)

**Задача:** Подписанное поле поиска.  
**Вывод:** Подпись и значок помогают определить назначение поля до ввода.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/search-input-group/default/bundle.1790128104928-e64d8f75-7a2f-425a-9d8e-f1c213cd8ecc.html: поле принимает dialog. Код показывает простое поле с подписью, отдельная анимация компонента не установлена. Фильтрация и клавиатурное представление результатов отсутствуют в проверенном демо.

## [morphing-search — starc007](https://21st.dev/@starc007/components/morphing-search)

**Задача:** Поиск компонентов из компактного триггера.  
**Вывод:** При открытии поискового диалога переводите фокус в поле и показывайте категории совпадений.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/starc007/morphing-search/default/bundle.1790276930257-b3c2d542-3c18-4c2f-b567-a290abd54418.html: нажатие Find components открыло сфокусированный поиск; tokens оставил Design tokens. Код использует clip-path, список с fade/translateY и ветку reduced motion duration 0; отдельные параметры перехода списка установлены не полностью. Запуск и reduced motion в браузере не проверены.

## [component-search — uiable](https://21st.dev/@uiable/components/component-search)

**Задача:** Контролируемое поле поиска компонентов.  
**Вывод:** Передавайте значение и изменение через управляемое поле; реальные результаты необходимо подключить отдельно.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/uiable/component-search/default/bundle.1789852542383-8fe76942-7152-4c79-bd90-01c35c88634d.html: ввод button изменил значение, результатов не показано. Код демонстрации хранит локальное состояние input, отдельной анимации не установлено. Фильтрация не представлена.

## [search-expand-nav — moumensoliman](https://21st.dev/@moumensoliman/components/search-expand-nav)

**Задача:** Поиск и недавние запросы в навигации.  
**Вывод:** При раскрытии поиска можно держать историю запросов рядом с навигацией, но необходимо отдельно проверять фильтрацию и закрытие.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/moumensoliman/search-expand-nav/default/bundle.1790350729585-9f9b2a48-782c-4e38-8b37-c150ae9756e0.html: открытое поле приняло grid, список Recent оставался видимым; закрытие не удалось подтвердить снимком. Код включает opacity/y/scale .2 с и x .4 с для элементов. Фильтрация, закрытие и reduced motion не проверены.

## Исключённые кандидаты

Border Beam Search содержит только декоративный текст Search; интерактивного поля не найдено. Stream Search принял запрос, но результата после отправки не показал. Они не включены в шесть записей.
