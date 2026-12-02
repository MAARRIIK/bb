# Search и command menus: вторая выборка

2 декабря 2026 г.; опубликованные desktop demo и код их бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [command-search](https://21st.dev/@arihantcodes_1f7b8c4d/components/command-search)

**Задача:** Демонстрация поиска команд с группами результатов.  
**Вывод:** Группируйте результаты по типу и показывайте доступные клавиши навигации; отдельно отличайте демонстрационный автоввод от настоящего поиска.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/arihantcodes_1f7b8c4d/command-search/default/bundle.1790017591136-eec4dafb-3e8f-4e54-9a64-6eefeb199138.html: автоматически сменился запрос ani на dia и изменились результаты. Код: ввод 170 мс/символ, удаление 80 мс, удержание 2800 мс, пауза 1000 мс; выделение spring stiffness 420/damping 34; каретка 1,1 с бесконечно. Ручной выбор и reduced motion не проверены.

## [search-empty](https://21st.dev/@arihantcodes_1f7b8c4d/components/search-empty)

**Задача:** Исправление запроса без результатов.  
**Вывод:** Предлагайте исправление и расширение области поиска рядом с объяснением отсутствия результатов.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/arihantcodes_1f7b8c4d/search-empty/default/bundle.1790148257351-2facd849-340f-40b2-bbe7-1a5822d0ac4c.html: выбор invoices сменил invocies на три результата. Код: переход текста opacity и y ±6, контента y 8, spring stiffness 500/damping 28; ветка reduced motion убирает смещение. Другие действия и reduced motion в браузере не проверены.

## [scry-flip-search-bar](https://21st.dev/@codeandchill/components/scry-flip-search-bar)

**Задача:** Раскрывающаяся компактная строка поиска.  
**Вывод:** При раскрытии переносите фокус в поле, а очистку и закрытие делайте различимыми состояниями одной кнопки.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/codeandchill/scry-flip-search-bar/default/bundle.1795795979299-ae217dcc-4e3d-483e-b934-b71f45dd8c78.html: нажатие Search раскрыло поле, кнопка стала Close search, поле получило фокус. Код: spring bounce 0, базовая длительность 0,7 с, другая фаза 1,15×; дополнительный переход 0,22 с cubic-bezier(.22,1,.36,1); reduced motion обнуляет длительность. Отправка запроса и reduced motion в браузере не проверены.

## [country-search-palette](https://21st.dev/@dhxwhy/components/country-search-palette)

**Задача:** Выбор страны с поиском по местному названию.  
**Вывод:** Показывайте местное название и регион в результатах, чтобы подтвердить правильность выбора.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/dhxwhy/country-search-palette/default/bundle.1791554736352-665276f3-ae4d-4b94-a70e-0079e27cc976.html: диалог показал результат Germany по deutschland, нажатие изменило выбранную страну с Japan на Germany. В коде fade слоя предварительного просмотра duration-300 (300 мс); анимация самого диалога и reduced motion не установлены. Автозакрытие и ручной ввод запроса не проверены.

## [expanding-search-bar](https://21st.dev/@emiralbayrak038/components/expanding-search-bar)

**Задача:** Компактный поиск с историей и популярными запросами.  
**Вывод:** В пустом раскрытом поиске можно показать историю и подсказки, сохраняя отдельное удаление отдельных записей и всей истории.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/emiralbayrak038/expanding-search-bar/default/bundle.1795792157468-cca3cd65-0a97-4667-ae8f-68946c26ea34.html: в открытое поле введено workspace, появилась Clear search, нажатие очистило поле. Код: поле opacity/x за 0,18 с с задержкой 0,05 с; панель spring stiffness 400/damping 32 и delay 0,05 с, начальные y -6 и scale .98; строки 0,18 с. Открытие из закрытого состояния, выбор подсказки и reduced motion не проверены.

## [command-palette](https://21st.dev/@emiralbayrak038/components/command-palette)

**Задача:** Поиск действий и страниц рабочего пространства.  
**Вывод:** Сохраняйте смысловые группы и подсказки клавиш; по запросу показывайте только подходящие действия.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/emiralbayrak038/command-palette/default/bundle.1795791831784-bb6cce4a-253a-4d8f-b83e-180f9440b9ff.html: ввод billing оставил Billing & invoices в группе Pages и показал очистку. Код: палитра входит от opacity 0, y 6, scale .98 через spring stiffness 420/damping 32. Выполнение, закрытие, клавиатура и reduced motion не проверены.

## Недоступный пример

Command Palette Action: опубликованный bundle показал iframe; содержимое и движение не проверены и в шесть записей не включены.
