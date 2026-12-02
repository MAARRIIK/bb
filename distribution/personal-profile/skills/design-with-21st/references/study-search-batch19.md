# Select: девятнадцатая выборка

2 декабря 2026 г.; опубликованные desktop demo. getAnimations опрашивался одновременно с действием каждые 40 мс; отмечены цели, принадлежащие исследуемому контролу или его меню. Лицензия отдельно не проверена.

## [member-selector — osiris-balonga](https://21st.dev/@osiris-balonga/components/member-selector)

**Задача:** Добавление участников.  
**Вывод:** Совмещайте поиск людей с видимым списком уже выбранных участников.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/osiris-balonga/member-selector/default/bundle.1768780041077.html: Add открыл поиск и список людей. При открытии document.getAnimations каждые 40 мс показал 200 мс на дочернем узле кнопки Add и 150 мс на кнопках списка; код содержит transition-all 200 мс. Поиск и добавление не проверены, reduced motion не измерен.

## [motion-ai-model-selector — paceui](https://21st.dev/@paceui/components/motion-ai-model-selector)

**Задача:** Выбор модели с описанием возможностей.  
**Вывод:** Показывайте краткое назначение модели рядом с её названием.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/paceui/motion-ai-model-selector/default/bundle.1795700157628-6be22fa3-3a48-42d2-bd58-e82e789a5dfa.html: клик открыл меню моделей. При открытии getAnimations каждые 40 мс обнаружил активные анимации 450 мс на обёртках menuitem и панели; код содержит spring 500/35. Выбор и reduced motion не проверены.

## [currency-select — f0rextasy](https://21st.dev/@f0rextasy/components/currency-select)

**Задача:** Выбор валюты.  
**Вывод:** Показывайте символ, название и буквенный код вместе.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/f0rextasy/currency-select/default/bundle.1792637727565-9ada4ca1-f730-4464-be57-58ae5d2a4131.html: выбрана Euro. При открытии getAnimations фиксировал listbox и стрелку с длительностью 200 мс и растущим временем; код стрелки transition-transform 200 мс с motion-reduce. Reduced motion в браузере не проверен.

## [tags-select — m.umairwaheedansari](https://21st.dev/@m.umairwaheedansari/components/tags-select)

**Задача:** Выбор набора тегов.  
**Вывод:** Показывайте выбранные теги отдельными метками с возможностью изменения.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/m.umairwaheedansari/tags-select/default/bundle.1756041512542.html: клик по react изменил состояние метки. getAnimations при действии показал анимации 300 мс на самих метках; свойства и reduced motion не проверены.

## [select — wensity](https://21st.dev/@wensity/components/select)

**Задача:** Выбор региона размещения.  
**Вывод:** Дополняйте регион кратким пояснением и кодом площадки.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/wensity/select/default/bundle.1790285262153-abefec2e-8890-4f40-a2e3-6b57adf84008.html: Asia Pacific изменил Europe. getAnimations при открытии зафиксировал 160 мс на combobox, 180 мс на открытой панели и 200 мс на стрелке; кодовые параметры всех свойств и reduced motion не проверены.

## [select — sean0205](https://21st.dev/@sean0205/components/select)

**Задача:** Выбор одного значения.  
**Вывод:** Отмечайте выбранный вариант и возвращайте его в триггер.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/select/default/bundle.1752036231001.html: открыты пять фруктов, выбран Cherry. getAnimations каждые 40 мс зафиксировал анимацию listbox 150 мс; код содержит fade, zoom 95% и slide по стороне. Reduced motion не проверен.
