# Search и select: двадцать первая выборка

2 декабря 2026 г.; опубликованные desktop demo. getAnimations опрашивался одновременно с действием каждые 40 мс; отмечены цели, принадлежащие исследуемому контролу или его меню. Лицензия отдельно не проверена.

## [live-preview-style-select — ruixen.ui](https://21st.dev/@ruixen.ui/components/live-preview-style-select)

**Задача:** Выбор визуального стиля.  
**Вывод:** Показывайте описание варианта до выбора и область предварительного просмотра рядом.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ruixen.ui/live-preview-style-select/default/bundle.1758909455534.html: открыты четыре градиента, выбрана Aqua Breeze. getAnimations при открытии зафиксировал listbox 150 мс; код содержит fade/zoom/slide. Действительное изменение preview и reduced motion не проверены.

## [c-select-2 — sean0205](https://21st.dev/@sean0205/components/c-select-2)

**Задача:** Выбор раздела с иконками.  
**Вывод:** Иконки рядом с названием могут ускорить поиск знакомых разделов.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/c-select-2/default/bundle.1790127482534-e5beb8ed-7444-4ff4-8c31-70fc430c4d0a.html: Security обновил поле и значение. getAnimations показал 100 мс на открытой панели Base UI. Свойства анимации и reduced motion не установлены.

## [c-select-23 — sean0205](https://21st.dev/@sean0205/components/c-select-23)

**Задача:** Множественный фильтр статусов.  
**Вывод:** Показывайте число выбранных вариантов, не закрывая список при каждом выборе.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/c-select-23/default/bundle.1790131926077-14a1c913-5499-4985-b995-f36501185ef0.html: выбор Canceled изменил счётчик с 5/6 на 6/6. При открытии в восьми выборках getAnimations с шагом 40 мс активных анимаций не обнаружено; кодовые параметры не установлены.

## [c-select-33 — sean0205](https://21st.dev/@sean0205/components/c-select-33)

**Задача:** Выбор размера.  
**Вывод:** Предлагайте понятное начальное приглашение до выбора значения.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/c-select-33/default/bundle.1790131887663-1a90a812-0556-4968-aef2-99fd73ecd8ad.html: выбран Medium. getAnimations показал 150 мс на listbox; код содержит fade/zoom/slide. Reduced motion не проверен.

## [ai-model-select — senommu](https://21st.dev/@senommu/components/ai-model-select)

**Задача:** Выбор модели и её настроек.  
**Вывод:** Сочетайте выбор модели с отдельной настройкой её режима и показывайте активные параметры в триггере.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/senommu/ai-model-select/default/bundle.1785634513838-49f5408d-af23-49c0-948f-44bef4b301fe.html: открыты модели и отдельные кнопки Edit, выбран GPT-5. getAnimations показал 200 мс на триггере и строках меню; код menuPresence .2 с, flyout .18 с. Изменение настроек и reduced motion не проверены.

## [sleek-ai-command-menu-cmdk-with-fuzzy-search — themeocean](https://21st.dev/@themeocean/components/sleek-ai-command-menu-cmdk-with-fuzzy-search)

**Задача:** Поиск команд и AI-действий.  
**Вывод:** Объединяйте разные типы действий в группах, сохраняя один поиск.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/themeocean/sleek-ai-command-menu-cmdk-with-fuzzy-search/default/bundle.1794203874696-9461b4a7-776c-4275-8c5a-f3d1b8de034e.html: клик открыл диалог, введён billing. getAnimations показал 200 мс непосредственно на dialog; код transition-all 200 мс с motion-reduce. Итог фильтрации и reduced motion в браузере не проверены.
