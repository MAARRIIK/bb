# Search и dropdown menus: пятая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [illos-command-palette — navedux](https://21st.dev/@navedux/components/illos-command-palette)

**Задача:** Вызов команд из интерфейса продукта.  
**Вывод:** Предлагайте часто используемые действия в группах и показывайте клавишу запуска выбранного результата.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/navedux/illos-command-palette/default/bundle.1793692041941-97395100-d5dd-4962-b656-3cad2430201a.html: кнопка открыла диалог и сфокусировала поиск; billing оставил Billing. Код иллюстрации содержит анимации длительностью 2,8 с и выключает их при reduced motion; анимация самого диалога не установлена. Запуск и reduced motion в браузере не проверены.

## [command-palette — sarmaasis](https://21st.dev/@sarmaasis/components/command-palette)

**Задача:** Команды рабочего пространства.  
**Вывод:** Подсвечивайте выбранную строку и сохраняйте название её группы после фильтрации.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sarmaasis/command-palette/default/bundle.1795585795455-3a52c060-3bf1-480c-ab55-3d3265be5b4f.html: billing оставил Billing and invoices в Workspace. Код выделения: transform 200 мс cubic-bezier(.22,1,.36,1), motion-reduce отключает переход. Выполнение и reduced motion в браузере не проверены.

## [command-menu-palette — uvain](https://21st.dev/@uvain/components/command-menu-palette)

**Задача:** Поиск действий с предварительным просмотром.  
**Вывод:** Показывайте детали выбранного результата рядом со списком, если они помогают принять решение до перехода.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/uvain/command-menu-palette/default/bundle.1790705766975-56ec5867-b029-4f08-893c-5f5c888f7c68.html: billing оставил Billing и обновил Preview с данными тарифа. В CSS бандла motion-safe enter/exit используют резервную длительность .15 с; их связь с этим встроенным состоянием и фактическая длительность диалога не проверены. Запуск и reduced motion не проверены.

## [command-palette — vovalopuh13](https://21st.dev/@vovalopuh13/components/command-palette)

**Задача:** Поиск страниц с панелью деталей.  
**Вывод:** Сверяйте панель деталей с выбранным результатом после фильтрации: в промежуточном снимке у Inbox ещё показывались данные Home.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/vovalopuh13/command-palette/default/bundle.1794563352868-58efadd2-5abb-489b-aba9-4f51011e8a7c.html: кнопка Search открыла диалог; inbox оставил один результат, непосредственно после ввода детали ещё показывали Home. Долговременное состояние не проверено; делать вывод о постоянной ошибке нельзя. Параметры движения палитры в бандле не установлены; действия и reduced motion не проверены.

## [dropdown — ddoemonn](https://21st.dev/@ddoemonn/components/dropdown)

**Задача:** Выбор области видимости.  
**Вывод:** Отражайте выбранную область прямо в триггере, чтобы состояние оставалось понятно после закрытия списка.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ddoemonn/dropdown/default/bundle.1785471430810-52926262-cf5a-441d-9935-b24f10b650cd.html: выбор Anyone at Acme закрыл список и обновил триггер. Код: вход spring 620/38 mass .6 с opacity .12 с; выход .12 с, scale .97 и y -6; выделение spring 700/46 mass .5; reduced motion duration 0. Клавиатура и reduced motion в браузере не проверены.

## [profile-dropdown-menu — emiralbayrak038](https://21st.dev/@emiralbayrak038/components/profile-dropdown-menu)

**Задача:** Меню профиля и действий аккаунта.  
**Вывод:** Показывайте имя и адрес над сгруппированными действиями, а опасный выход отделяйте визуально.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/emiralbayrak038/profile-dropdown-menu/default/bundle.1795791497074-17dc8127-e552-4b15-95f7-4fccdc87cc1e.html: изначально открытое меню закрылось кликом по триггеру и фокус вернулся на него. Код: панель spring 420/30 с выходом opacity 0, y -6, scale .97; подсветка spring 500/38. Действия, клавиатура и reduced motion не проверены.
