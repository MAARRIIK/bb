# Buttons: тридцать первая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## astryx-button

- Страница: https://21st.dev/@Astryxdesign/components/astryx-button
- Задача: Система вариантов кнопок
- Вывод: Различать приоритет действий при едином тактильном отклике.
- Проверка: Live: Primary при удержании scale .98; в бандле active scale(.98), token fast 125 мс. Клавиатура и действие не проверены. Бандл: https://cdn.21st.dev/larsen66/astryx-button/default/bundle.1783360425750.html
- Движение подтверждено: да

## astryx-button-group

- Страница: https://21st.dev/@Astryxdesign/components/astryx-button-group
- Задача: Группа действий
- Вывод: Собирать связанные действия в доступную группу с подписями.
- Проверка: Live: Clipboard actions и Copy, hover и click проверены; изменение transform выбранных узлов не измерено. Бандл содержит transition transform с fast 125 мс, применение к выбранной кнопке отдельно не установлено. Буфер обмена не проверен. Бандл: https://cdn.21st.dev/Astryxdesign/astryx-button-group/default/bundle.1783349964955.html
- Движение подтверждено: нет

## button

- Страница: https://21st.dev/@avanishverma4/components/button
- Задача: Трёхмерная кнопка
- Вывод: Подвижная кнопка и глубина тени создают ощущение нажатия.
- Проверка: Live: первая кнопка переключения темы увеличилась при hover до 1,099, при удержании scale 0,955. Код: hover 1,1, tap .95, spring stiffness 300 damping 20. Остальные кнопки демо отдельно не проверены. Бандл: https://cdn.21st.dev/avanishverma4/button/default/bundle.1758259115024.html
- Движение подтверждено: да

## flame-button

- Страница: https://21st.dev/@ayushmxxn/components/flame-button
- Задача: Кнопка с пламенем
- Вывод: Свечение может добавлять акцент вокруг внешней ссылки.
- Проверка: Live: FOLLOW ON X, hover и click проверены; движения выбранных узлов не измерено. Код: opacity 150 мс ease-out и обновление requestAnimationFrame с коэффициентом .15. Переход по ссылке и визуальные кадры не проверены. Бандл: https://cdn.21st.dev/ayushmxxn/flame-button/default/bundle.1788764046913-baa98363-2c57-4da3-b49c-52f8345392fb.html
- Движение подтверждено: нет

## metal-button

- Страница: https://21st.dev/@arihantcodes_1f7b8c4d/components/metal-button
- Задача: Металлическая кнопка
- Вывод: Материальная текстура может сопровождать премиальное действие.
- Проверка: Live: Upgrade to Pro при удержании scale .97. Код: active scale .97 и transition transform/background 200 мс ease-out. Покупка не проверена. Бандл: https://cdn.21st.dev/arihantcodes_1f7b8c4d/metal-button/default/bundle.1788807791052-57bba120-cfcc-479f-8224-7ae3d8c6d539.html
- Движение подтверждено: да

## plastic-button

- Страница: https://21st.dev/@axelwesselgren/components/plastic-button
- Задача: Пластиковая кнопка
- Вывод: Небольшое сжатие усиливает ощущение нажатия.
- Проверка: Live: Click Me при удержании промежуточный scale .987; код active scale .98 и transition-all 200 мс. Назначение клика не проверено. Бандл: https://cdn.21st.dev/axelwesselgren/plastic-button/default/bundle.1749335812699.html
- Движение подтверждено: да
