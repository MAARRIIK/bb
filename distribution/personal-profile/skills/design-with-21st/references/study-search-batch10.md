# Search и dropdown menus: десятая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [action-searchbar — koustubhayadiyala36](https://21st.dev/@koustubhayadiyala36/components/action-searchbar)

**Задача:** Ввод запроса с предлагаемыми действиями.  
**Вывод:** Если список не фильтруется по введённому тексту, обозначайте его как предложения, а не результаты поиска.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/koustubhayadiyala36/action-searchbar/default/bundle.1764332963393.html: фокус и ввод hello раскрыли пять предложений, они не отфильтровались. Код: раскрытие height .4 с, stagger .1 с, вход строк y 20 за .3 с, выход .2 с. Запуск и reduced motion не проверены.

## [web-search — kvnkld](https://21st.dev/@kvnkld/components/web-search)

**Задача:** Показ прогресса и источников веб-поиска.  
**Вывод:** Позволяйте свернуть подробный список источников, сохраняя заголовок поискового запроса.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/kvnkld/web-search/default/bundle.1785545131887-fa0f5120-b757-4583-8cfd-641f3a40607d.html: Toggle results изменил expanded состояние; подробный список остался в DOM при закрытии. CSS: shimmer 2.7 с infinite, индикаторы opacity .22–.32 с и scale .26–.36 с; предусмотрено отключение анимации в reduced motion. Состояние доступности скрытого списка и reduced motion в браузере не проверены.

## [searchable-question-index — ibrandify](https://21st.dev/@ibrandify/components/searchable-question-index)

**Задача:** Поиск по базе вопросов с категориями.  
**Вывод:** Показывайте количество совпадений и позволяйте сочетать поиск с фильтром категории.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ibrandify/searchable-question-index/default/bundle.1791683072920-c4eed981-fe36-413f-97f8-422289c43b3c.html: Billing сократил пять статей до двух, статус сообщил 2 matching answers; вопрос раскрывался. Код задаёт поворот стрелки за 200 мс. Поиск текстом и reduced motion не проверены.

## [chat-search — aadixc0de](https://21st.dev/@aadixc0de/components/chat-search)

**Задача:** Поиск по истории диалогов с фильтром автора.  
**Вывод:** Показывайте совпадения в контексте сообщения и ограничивайте область поиска по автору.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/aadixc0de/chat-search/default/bundle.1794447862423-a140182e-475c-4b65-aad9-2a2dfd331614.html: выбор Your messages изменил число найденных чатов с четырёх до двух, совпадения выделены в тексте. Код кнопок: переход background/color 150 мс, active scale 100 мс; анимация изменения результатов не установлена. Переход к чату и reduced motion не проверены.

## [action-dropdown-button-group — shadcnspace](https://21st.dev/@shadcnspace/components/action-dropdown-button-group)

**Задача:** Разделённая кнопка основного и дополнительных действий.  
**Вывод:** Разделённый триггер оставляет основное действие видимым и раскрывает связанные варианты рядом.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/shadcnspace/action-dropdown-button-group/default/bundle.1788832714983-fb4175e6-6902-4b4d-b6d9-e8e6753f027d.html: стрелка открыла Commit & Push, Commit & Sync и Amend Last Commit; выбор закрыл меню, подпись Execute осталась. Код меню содержит fade, zoom 95% и slide по стороне; длительность не установлена. Реальное выполнение и reduced motion не проверены.

## [dropdown-menu — wensity](https://21st.dev/@wensity/components/dropdown-menu)

**Задача:** Настройки с группами разделов.  
**Вывод:** Названия групп и подсказки сочетаний клавиш помогают находить команды в меню настроек.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/wensity/dropdown-menu/default/bundle.1790306745986-b64459e5-beff-4bc4-a8ae-2012e90e4ad5.html: изначально открытое меню Settings показывало группы Account и Workspace; нажатие триггера запустило закрытие. Параметры движения в коде не установлены; действия и reduced motion не проверены.
