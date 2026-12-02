# Command menus: четвёртая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [command-palette — ddoemonn](https://21st.dev/@ddoemonn/components/command-palette)

**Задача:** Поиск действий над документом.  
**Вывод:** Показывайте количество подходящих команд и описание там, где оно помогает понять действие.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ddoemonn/command-palette/default/bundle.1785470520515-5d235e21-9cd6-4a68-b0bf-675176102f96.html: открытие сфокусировало поле; export сузил восемь команд до Export as PDF, статус сообщил один результат. Код: панель spring stiffness 420/damping 36/mass .9, opacity .16 с; фон входит .2 с, выходит .15 с; reduced motion задаёт нулевую длительность. Выполнение, клавиатура и reduced motion в браузере не проверены.

## [command-palette — ebnsina](https://21st.dev/@ebnsina/components/command-palette)

**Задача:** Навигация по действиям приложения.  
**Вывод:** Группируйте команды и озвучивайте число результатов при изменении поиска.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/ebnsina/command-palette/default/bundle.1793472718827-fbfc5f3e-354e-40e0-b75c-b73ac3a87a3e.html: открытие диалога сфокусировало поле; profile оставил View profile и статус 1 result. В коде highlight использует transition opacity .12s, перемещение выделения вызывается с параметром 140; переход открытия и reduced motion не установлены. Выполнение и клавиатура не проверены.

## [command-palette — infiniterraetincelle](https://21st.dev/@infiniterraetincelle/components/command-palette)

**Задача:** Поиск по навигации и действиям рабочего пространства.  
**Вывод:** Добавьте к команде короткое описание и сочетание клавиш, когда название само по себе неоднозначно.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/infiniterraetincelle/command-palette/default/bundle.1795783507560-4812edfa-02fe-4980-98ce-8356d38def6d.html: billing сузил группы до Billing and plans с описанием и сочетанием. В просмотренном коде найден только общий transition default .15s, который нельзя уверенно отнести к открытию; параметры анимации палитры не установлены. Выполнение и reduced motion не проверены.

## [command-palette — moumensoliman](https://21st.dev/@moumensoliman/components/command-palette)

**Задача:** Подготовка набора команд перед применением.  
**Вывод:** Отображайте выбранные действия отдельными удаляемыми метками и включайте Apply только при наличии подготовленных команд.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/moumensoliman/command-palette/default/bundle.1790350756334-e165cf3c-3f8a-4bbd-9c5a-3d88dbcd9971.html: выбор Archive добавил метку, убрал его из списка и включил Apply 1. Код: метка .24 с с opacity/scale/blur, смена списка .3 с, исходящий слой .16 с; видны ветки без движения. Apply и reduced motion в браузере не проверены.

## [command-palette — murad-sinatra](https://21st.dev/@murad-sinatra/components/command-palette)

**Задача:** Переход к страницам и действиям.  
**Вывод:** Группы Pages и Actions помогают различать переход и действие даже в короткой палитре.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/murad-sinatra/command-palette/default/bundle.1792637136939-be5251dc-5826-4b6b-9452-658516d02423.html: открытие сфокусировало поле, inbox оставил только Inbox. CSS: opacity фона .16 с; opacity и transform панели используют --mors-duration-fast=.14 с. Выполнение, клавиатура и reduced motion не проверены.

## [command-palette — my](https://21st.dev/@my/components/command-palette)

**Задача:** Палитра команд с группами и быстрым поиском.  
**Вывод:** Сохраняйте группу результата после фильтрации и визуально выделяйте текущий вариант.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/my/command-palette/default/bundle.1795605389054-c06df358-a138-47f5-9b70-0532e6f8f484.html: кнопка открыла диалог, profile оставил View Profile. Код: вход spring 560/40, mass .5, выход .12 с; выделение spring 480/38; reduced motion использует .1 с для панели и 0 для выделения. Исполнение, клавиатура и reduced motion в браузере не проверены.
