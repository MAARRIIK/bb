# Search, command menus и dropdowns: выборочное изучение

Проверено 2 декабря 2026 г. в desktop headless-сессии на опубликованных демо. Это исследование взаимодействий, не проверка лицензий или пригодности к копированию. Сессия закрыта. Анимация и доступность не считаются проверенными без отдельного указания ниже.

## [aria-css-searchfield](https://21st.dev/@adobe/components/aria-css-searchfield)

**Задача:** Компактный поиск документов в интерфейсе.  
**Вывод:** У поля есть постоянная подпись; кнопка очистки появляется после ввода и не занимает внимание в пустом состоянии.  
**Наблюдение и ограничения:** Desktop live bundle https://cdn.21st.dev/adobe/aria-css-searchfield/default/bundle.1792498555549-60ed5f44-9b09-488a-b5ff-39063017fd61.html: ввод documents добавил кнопку очистки. Анимация, действие очистки и клавиатурные сценарии не проверены.

## [tailwind-commandpalette](https://21st.dev/@adobe/components/tailwind-commandpalette)

**Задача:** Поиск и запуск команд приложения.  
**Вывод:** Открывайте палитру с фокусом в поиске; сразу показывайте команды, затем сужайте список по запросу.  
**Наблюдение и ограничения:** Desktop live bundle https://cdn.21st.dev/adobe/tailwind-commandpalette/default/bundle.1792510611489-49fb74da-7326-4c1a-8b27-171c9508c493.html: кнопка открыла диалог с пятью пунктами; ввод save оставил Save. Горячая клавиша, выполнение, закрытие, анимация и reduced motion не проверены.

## [inline-dropdown](https://21st.dev/@al11o/components/inline-dropdown)

**Задача:** Контекстные действия над проектом.  
**Вывод:** Группируйте связанные действия разделителями и размещайте удаление в отдельной завершающей группе.  
**Наблюдение и ограничения:** Desktop live bundle https://cdn.21st.dev/al11o/inline-dropdown/default/bundle.1748877333725.html: клик по DemoOne раскрыл действия Add Favorite, Edit Name, New Deployment, Duplicate, Analytics, Transfer Project, Project Settings и Delete Project с разделителями. Действия, клавиатура и анимация не проверены; наличие AnimatePresence в бандле само по себе не доказывает конкретное движение.

## [beam-search](https://21st.dev/@arihantcodes_1f7b8c4d/components/beam-search)

**Задача:** Поиск по небольшому списку компонентов с заметным фокусом.  
**Вывод:** Фильтруйте список сразу при вводе; декоративный акцент фокуса должен оставаться вторичным относительно текста и результатов.  
**Наблюдение и ограничения:** Desktop live bundle https://cdn.21st.dev/arihantcodes_1f7b8c4d/beam-search/default/bundle.1790144967364-79ce3a64-1721-40ff-8137-7edd17f1ef6f.html: запрос avatar оставил Avatar Stack, появилась Clear; скриншот показал цветное свечение под полем. CSS бандла содержит beam-hue-shift 12s и beam-hue-shift-bloom 8s с infinite. Фактическая траектория, reduced motion, очистка и горячая клавиша не проверены.

## Непроверенные кандидаты

Smooth Dropdown, Ant Design Dropdown и Cue Expandable Book Search Palette: в доступной HTML-странице не найден адрес бандла соответствующего компонента; демо и движение не проверены. Не считать их изученными.
