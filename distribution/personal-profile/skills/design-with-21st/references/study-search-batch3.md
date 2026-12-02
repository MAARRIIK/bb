# Search и dropdown menus: третья выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [user-dropdown](https://21st.dev/@aymanch-03/components/user-dropdown)

**Задача:** Меню учётной записи.  
**Вывод:** Соберите идентичность и статус вверху, сгруппируйте настройки, поддержку и выход разделителями.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/aymanch-03/user-dropdown/default/bundle.1753807468275.html: клик по аватару открыл меню со статусом и группами действий. Код показывает Radix menu и вложенное меню статуса; параметры движения не установлены. Вложенное меню, действия, клавиатура и reduced motion не проверены.

## [dropdown-01](https://21st.dev/@avanishverma4/components/dropdown-01)

**Задача:** Выбор тарифного плана.  
**Вывод:** Варианты могут содержать краткое пояснение; после выбора обновляйте и сам триггер, и подтверждение выбора.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/avanishverma4/dropdown-01/default/bundle.1762004567193.html: открыты четыре плана; Professional Plan изменил подпись и закрыл список. Код: список opacity и y -10 за 0,2 с, пункты opacity/x -20 за 0,2 с со ступенью 0,05 с, стрелка 0,3 с, галочка spring 500/30. Клавиатура и reduced motion не проверены.

## [dropdown-menu10](https://21st.dev/@bundui/components/dropdown-menu10)

**Задача:** Контекстное меню помощи.  
**Вывод:** Короткое меню с заголовком и иконками даёт быстрый доступ к документации и поддержке.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/bundui/dropdown-menu10/default/bundle.1787251959933-a1315719-62db-48b2-ae5b-e03cfedd61cb.html: изначально открытое меню Need help? закрылось кликом по триггеру. Код: Radix menu, defaultOpen и sideOffset 6; точные параметры движения не установлены. Ссылки, клавиатура и reduced motion не проверены.

## [dropdown-menu11](https://21st.dev/@bundui/components/dropdown-menu11)

**Задача:** Вставка блока в редактор.  
**Вывод:** Дайте каждому типу блока короткое объяснение, чтобы различать похожие действия до выбора.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/bundui/dropdown-menu11/default/bundle.1787253849499-ac3657a5-9d4b-4295-adfc-5de73c6c9f8c.html: открыто меню Add block с Text, Quote, Divider и двумя заголовками; нажатие триггера запустило закрытие. Код: fade, scale 95% и slide от стороны меню; численная длительность не установлена. Выбор блока, клавиатура и reduced motion не проверены.

## [profile-dropdown](https://21st.dev/@arihantcodes_1f7b8c4d/components/profile-dropdown)

**Задача:** Профиль с переключателем темы.  
**Вывод:** В меню профиля помещайте переключатель темы как явно выбранную пару состояний.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/arihantcodes_1f7b8c4d/profile-dropdown/default/bundle.1788796534398-7d2e0435-b42e-4cd9-a310-3cdf5f67c9b0.html: нажатие Dark mode добавило выбранное оформление кнопке. Код: hover scale 1,03, tap 0,97, spring stiffness 400/damping 17; строки имеют transition-all 200 мс. Меню открывалось автоматически; закрытие, сохранение темы и reduced motion не проверены.

## [favicon-search](https://21st.dev/@educalvolpz/components/favicon-search)

**Задача:** Поиск ссылок с фавиконами и описаниями.  
**Вывод:** Подсвечивайте совпадение в названии и сохраняйте подпись результата; отдельно проверяйте фактическую фильтрацию источника данных.  
**Доказательство и ограничения:** Живой desktop bundle https://cdn.21st.dev/educalvolpz/favicon-search/default/bundle.1789896119545-70304cec-6794-4fec-a9b1-2d07641abcf9.html: фокус и ввод figma раскрыли список, подсветили Figma, но прочие результаты остались. Код: panel spring bounce 0,1 duration 0,25 с, строки со ступенью 0,03 с; reduced motion задаёт duration 0. Выбор результата и reduced motion в браузере не проверены.
