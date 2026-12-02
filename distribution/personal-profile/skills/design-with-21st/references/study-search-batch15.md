# Фильтры и select: пятнадцатая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. В одном примере изменение высоты измерено во времени; остальные параметры только из кода. Лицензия отдельно не проверена.

## [filter-menu — flohoeller](https://21st.dev/@flohoeller/components/filter-menu)

**Задача:** Фильтрация сделок по группам.  
**Вывод:** Показывайте выбранные фильтры отдельными удаляемыми метками и количество в каждой группе.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/flohoeller/filter-menu/default/bundle.1792642035025-1edc5687-2a18-4494-adee-78d0942c5289.html: закрытие Stage измерено в браузере: высота 147 px при 0 мс, 43.7 px при 70 мс, 6.9 px при 150 мс, 0 при 300 мс. Параметры перехода в коде не установлены; reduced motion не проверен.

## [mic-selector — aadixc0de](https://21st.dev/@aadixc0de/components/mic-selector)

**Задача:** Выбор микрофона перед голосовым диалогом.  
**Вывод:** Показывайте текущий микрофон и уровень входного сигнала рядом с вариантами.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/aadixc0de/mic-selector/default/bundle.1794607202524-b0ee889b-ef2f-4631-9a98-2502411acce1.html: меню показало четыре варианта и индикатор уровня; демо автоматически изменило выбранный микрофон. Код меню opacity/scale/translate 180 мс, выход 140 мс с веткой reduced motion; движение по времени не измерено.

## [o-select — azabroflovski](https://21st.dev/@azabroflovski/components/o-select)

**Задача:** Выбор языка.  
**Вывод:** Показывайте название и короткий код языка, а недоступные варианты не скрывайте.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/azabroflovski/o-select/default/bundle.1792636157887-13e5d2ef-78b9-40c6-b195-76cb1a890c26.html: выбор Русский изменил English; Deutsch был disabled. Параметры анимации в коде не установлены; измерение открытия не удалось. Reduced motion не проверен.

## [select — boardui](https://21st.dev/@boardui/components/select)

**Задача:** Выбор ценового диапазона.  
**Вывод:** Указывайте активный ценовой фильтр в триггере после выбора.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/boardui/select/default/bundle.1794487240680-dfb9d5c2-6420-4d15-ac5c-a26217a0c58b.html: выбор Under $100 закрыл список. Код стрелки transition-transform 200 мс; фактическое движение по времени и фильтрация не проверены.

## [glass-select — deepraj21](https://21st.dev/@deepraj21/components/glass-select)

**Задача:** Выбор оформления.  
**Вывод:** Добавьте высококонтрастный режим в группу вариантов оформления, если приложение его поддерживает.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/deepraj21/glass-select/default/bundle.1792636295346-f179737a-838f-4cb8-9d10-3802880e3439.html: Automatic раскрыл Light, Dark и High contrast; выбран High contrast. Код триггера задаёт transform 300 мс; фактическое изменение оформления и движение не измерены.

## [r-select — edwinvakayil](https://21st.dev/@edwinvakayil/components/r-select)

**Задача:** Выбор фреймворка в форме.  
**Вывод:** Подпись и пояснение над выбором уточняют, на что повлияет значение.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/edwinvakayil/r-select/default/bundle.1787242564593-a9bde552-cdcb-4b75-84ea-a956fb2909a8.html: Framework открыл пять вариантов, выбран Astro. Код панели opacity вход .34 с, выход .22 с, scale .985 и y -5; движение по времени и reduced motion не проверены.
