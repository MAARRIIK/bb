# Command menus: тринадцатая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [command — sean0205](https://21st.dev/@sean0205/components/command)

**Задача:** Сгруппированные команды с недоступным пунктом.  
**Вывод:** Показывайте недоступные действия и сочетания клавиш в их смысловых группах.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/command/default/bundle.1761027402425.html: Calculator был disabled; billing оставил Billing в Settings. Длительность движения результатов в коде не установлена. Выбор и reduced motion не проверены.

## [command-menu — shugar](https://21st.dev/@shugar/components/command-menu)

**Задача:** Команды и группы в поисковом меню.  
**Вывод:** Уберите несоответствующие группы при фильтрации, сохранив заголовок оставшейся группы.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/shugar/command-menu/default/bundle.1752154497275.html: после открытия запрос group оставил два пункта Group 1. Код задаёт opacity/scale панели 300 мс и opacity фона 300 мс. Выбор и reduced motion не проверены.

## [matte-commands-menu — sltowl](https://21st.dev/@sltowl/components/matte-commands-menu)

**Задача:** Локальный поиск быстрых команд.  
**Вывод:** Уточняйте, если демо выполняет поиск локально и не запускает реальные переходы.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sltowl/matte-commands-menu/default/bundle.1791170747859-bbb607a4-6094-4cd0-8b68-1a69c5849686.html: Quick commands открыл сфокусированный поиск; rename оставил Rename workspace. CSS панели grid-template-rows .34 с, opacity .2 с; reduced motion отключает переходы. Выполнение и reduced motion в браузере не проверены.

## [command — wensity](https://21st.dev/@wensity/components/command)

**Задача:** Поиск команд с группами и подсказками.  
**Вывод:** Подсказки клавиш можно показывать в строках и внизу палитры.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/wensity/command/default/bundle.1790295048706-18007920-5c29-4236-8fbd-9eff42e769ba.html: profile оставил View profile в Account. Код задаёт переход цвета строки 100 мс; анимация палитры не установлена. Выполнение и reduced motion не проверены.

## [command-menu — victor-teles](https://21st.dev/@victor-teles/components/command-menu)

**Задача:** Поиск команд рабочего пространства.  
**Вывод:** Объясняйте причину недоступности команды прямо в её строке.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/victor-teles/command-menu/default/bundle.1792282625362-2d997f69-19e2-4960-a96e-1d19c17bd256.html: Export workspace был disabled с пометкой Owners only; settings оставил Workspace settings. Код: новые строки fade 120 мс, перемещение 200 мс, высота 160 мс; есть motion-reduce. Выполнение и reduced motion в браузере не проверены.

## [command-palette — aadixc0de](https://21st.dev/@aadixc0de/components/command-palette)

**Задача:** Единый поиск чатов, действий и моделей.  
**Вывод:** Подсвечивайте совпадающие фрагменты и разделяйте результаты по типу.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/aadixc0de/command-palette/default/bundle.1794440503413-bf9f03e9-03c6-424a-8eb5-198d2e95cfd1.html: ввод ckout оставил совпадающий чат checkout с подсветкой. Код: opacity панели и фона 150 мс, выход 110 мс, высота 150 мс с motion-reduce. Количество статуса непосредственно после изменения ещё показывало прежнее значение; устойчивость и выполнение не проверены.
