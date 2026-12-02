# Dropdown menus: восьмая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [activity-dropdown — minhxthanh](https://21st.dev/@minhxthanh/components/activity-dropdown)

**Задача:** Раскрывающийся список активности.  
**Вывод:** Краткая сводка количества событий может раскрывать детали без перехода на другой экран.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/minhxthanh/activity-dropdown/default/bundle.1764078672756.html: клик перевёл контейнер в grid-rows 1fr и opacity 100, показав пять событий. Код: раскрытие и поворот стрелки 500 мс cubic-bezier(.4,0,.2,1). Клавиатура и reduced motion не проверены.

## [action-dropdown — moumensoliman](https://21st.dev/@moumensoliman/components/action-dropdown)

**Задача:** Выбор режима с вложенными вариантами.  
**Вывод:** Добавьте пояснения к режимам и отдельный путь внутри вложенного меню.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/moumensoliman/action-dropdown/default/bundle.1782596362441.html: Deep audit раскрыл вложенную группу Keyboard flow с вариантами Tab order и Shortcuts. Код: смена вложенного содержимого .14 с, выход .1 с; ветка reduced motion задаёт duration 0. Выбор глубинного варианта и reduced motion в браузере не проверены.

## [dropdown-menu — originui](https://21st.dev/@originui/components/dropdown-menu)

**Задача:** Компактное меню действий.  
**Вывод:** Для небольшого набора контекстных действий достаточно компактного меню у триггера.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/originui/dropdown-menu/default/bundle.1788786513930-6749bc95-b8f5-4e62-a887-20644b1f4714.html: открылись четыре пункта; выбор Option 2 инициировал закрытие. Код содержит fade, zoom 95% и slide по стороне; длительность не установлена. Действие и reduced motion не проверены.

## [dropdown-menu — preetsuthar17](https://21st.dev/@preetsuthar17/components/dropdown-menu)

**Задача:** Меню аккаунта с вложенным приглашением.  
**Вывод:** Для второстепенного способа действия используйте вложенную группу с понятным родительским пунктом.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/preetsuthar17/dropdown-menu/default/bundle.1752658109922.html: Open Menu раскрыл аккаунт, Invite users открыл подменю Email, Message и More. Параметры движения в коде не установлены; вызов приглашения, клавиатура и reduced motion не проверены.

## [user-profile-dropdown — ravikatiyar162](https://21st.dev/@ravikatiyar162/components/user-profile-dropdown)

**Задача:** Действия над профилем пользователя.  
**Вывод:** Расположите быстрые способы связи над остальными действиями над профилем.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ravikatiyar162/user-profile-dropdown/default/bundle.1758910187088.html: показаны Message, Call и Open, затем Set status, Move, Edit, Share и Delete; клик Set status инициировал закрытие меню, дальнейший эффект не подтверждён. Код содержит fade, zoom 95% и slide по стороне; длительность не установлена. Действия и reduced motion не проверены.

## [dropdown-menu — sean0205](https://21st.dev/@sean0205/components/dropdown-menu)

**Задача:** Меню аккаунта и вложенные настройки команды.  
**Вывод:** Показывайте доступные и недоступные действия внутри вложенного меню, не скрывая контекст родительской группы.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/sean0205/dropdown-menu/default/bundle.1752865023411.html: Team Settings открыл вложенное меню с disabled Permissions и Invite Members. Код содержит fade, zoom 95% и slide по стороне; длительность не установлена. Действия и reduced motion не проверены.
