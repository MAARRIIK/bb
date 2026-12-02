# Select: восемнадцатая выборка

2 декабря 2026 г.; опубликованные desktop demo. При открытии одновременно с кликом опрашивался document.getAnimations каждые 40 мс. Опрос был глобальным: связь анимаций с элементом не подтверждена, поэтому verified_motion=false для всех записей. Лицензия отдельно не проверена.

## [px-select — lumesec](https://21st.dev/@lumesec/components/px-select)

**Задача:** Выбор модели для диалога.  
**Вывод:** Кратко объясняйте различия моделей в раскрытом списке.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/lumesec/px-select/default/bundle.1794258503320-bf378711-5b5f-419b-94e9-6c064a758364.html: выбор Large заменил Medium. При повторном открытии getAnimations каждые 40 мс показал запущенные 220 и 300 мс анимации; код содержит animate duration 220 и вращение стрелки 300 мс. Reduced motion не проверен.

## [multi-select — kuratlielia](https://21st.dev/@kuratlielia/components/multi-select)

**Задача:** Множественный выбор фреймворков.  
**Вывод:** Показывайте выбранные значения в триггере и отдельное действие очистки.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/kuratlielia/multi-select/default/bundle.1790950571202-91629d04-8789-438c-ad1c-1f47c0a90f43.html: открыты выбранные React и Svelte, добавлен Vue. При открытии getAnimations с шагом 40 мс показал активные анимации 160 и 580 мс; код содержит выход панели .13 с и reduced-motion ветку. Назначение каждой измеренной анимации отдельно не определено.

## [tree-select — klyv-ui](https://21st.dev/@klyv-ui/components/tree-select)

**Задача:** Выбор команд в иерархии.  
**Вывод:** Для частично выбранной группы отображайте смешанное состояние и количество выбранных элементов.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/klyv-ui/tree-select/default/bundle.1792117030071-ca7456a0-1d0b-481e-bad6-8fffea3ad680.html: Engineering имел mixed состояние; выбран Mobile. При открытии после задержки браузер показал несколько активных анимаций 150 и 100 мс; код содержит opacity 100 мс. Связь каждой анимации с узлом не определена; reduced motion не проверен.

## [select — halaska-studio](https://21st.dev/@halaska-studio/components/select)

**Задача:** Выбор приоритета.  
**Вывод:** Дайте компактный список значений с ясным названием действия.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/halaska-studio/select/default/bundle.1790834774489-c334034c-cc7f-4f0a-b276-c675f644c453.html: открылись Low, Normal, Urgent; выбран Urgent. getAnimations при открытии зафиксировал несколько анимаций 250 мс и одну 150 мс; их отдельные цели и reduced motion не определены.

## [select — kanchanasw](https://21st.dev/@kanchanasw/components/select)

**Задача:** Выбор инструмента.  
**Вывод:** Иконка и текст помогают различать инструменты в компактном списке.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/kanchanasw/select/default/bundle.1793426218210-f50e2d9c-47e0-4f2b-a2e8-b77649fff7f0.html: открылись Pen, Pencil, Brush; выбран Brush. getAnimations при открытии показал две активные анимации 400 мс, их текущие времена росли с 0 до 233 мс. Свойства и reduced motion не установлены.

## [liquid-select — liquefy-ui](https://21st.dev/@liquefy-ui/components/liquid-select)

**Задача:** Выбор страны.  
**Вывод:** Сохраняйте подпись и пояснение поля при выборе страны.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/liquefy-ui/liquid-select/default/bundle.1790382085337-2ccbe0ec-b2aa-40d9-b8cc-9e454ea0be1a.html: раскрылись страны, Australia disabled; выбрана Germany. getAnimations при открытии зафиксировал анимации 160, 240, 380 и 420 мс; код содержит spring с разными stiffness/damping. Цели анимаций и reduced motion отдельно не проверены.
