# Select: двадцатая выборка

2 декабря 2026 г.; опубликованные desktop demo. getAnimations опрашивался одновременно с действием каждые 40 мс; отмечены цели, принадлежащие исследуемому контролу или его меню. Лицензия отдельно не проверена.

## [select — preetsuthar17](https://21st.dev/@preetsuthar17/components/select)

**Задача:** Выбор пользователя.  
**Вывод:** Имя и аватар помогают распознать человека до выбора.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/preetsuthar17/select/default/bundle.1751034288718.html: открылось три пользователя, выбрана Jane Smith. getAnimations при открытии зафиксировал listbox 150 мс и стрелку 200 мс; код содержит fade/zoom/slide. Reduced motion не проверен.

## [select — robertlib](https://21st.dev/@robertlib/components/select)

**Задача:** Нативный выбор страны в форме.  
**Вывод:** Укажите, зачем нужна страна, и обозначьте обязательное поле.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/robertlib/select/default/bundle.1792641800490-528024b3-2d37-42e1-833c-800359aa3e41.html: программное изменение native select на Canada отразилось в выбранном option. Анимация нативного системного списка не измерена; отправка и доступность клавиатурой не проверены.

## [behavioral-history-select — ruixen.ui](https://21st.dev/@ruixen.ui/components/behavioral-history-select)

**Задача:** Выбор с историей фреймворков.  
**Вывод:** Недавние значения могут сокращать повторный выбор, если их порядок действительно подтверждён использованием.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ruixen.ui/behavioral-history-select/default/bundle.1758910283981.html: выбрана Next.js из списка; история повторных выборов не проверена. getAnimations показал 150 мс на самом listbox; код содержит fade/zoom/slide. Reduced motion не проверен.

## [input-with-select — ruixen.ui](https://21st.dev/@ruixen.ui/components/input-with-select)

**Задача:** Поле суммы с валютой.  
**Вывод:** Держите единицу измерения рядом с числовым полем, чтобы контекст суммы оставался видимым.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ruixen.ui/input-with-select/default/bundle.1756917192391.html: список USD/EUR/INR открылся, выбрана EUR. getAnimations показал 150 мс на listbox; код содержит fade/zoom/slide. Расчёт суммы и reduced motion не проверены.

## [font-family-select — sean0205](https://21st.dev/@sean0205/components/font-family-select)

**Задача:** Выбор семейства шрифта.  
**Вывод:** Держите название текущего шрифта в компактном триггере редактора.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/font-family-select/default/bundle.1790134229692-a7de7008-1ef4-425f-a4ad-21fa1e8db9ed.html: открыты Inter, Mono и Serif; выбран Mono. getAnimations показал 100 мс на открытой панели Base UI; свойства анимации и reduced motion не установлены.

## [c-select-14 — sean0205](https://21st.dev/@sean0205/components/c-select-14)

**Задача:** Выбор значения для отправки формы.  
**Вывод:** Оставляйте отдельную кнопку отправки, когда изменение поля не должно сразу запускать действие.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/c-select-14/default/bundle.1790125494708-171f4953-96d5-4bde-9b11-61db3c5b6930.html: выбран Banana, Submit не проверен. getAnimations показал 150 мс на listbox; код содержит fade/zoom и смещение по стороне. Reduced motion не проверен.
