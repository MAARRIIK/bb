# Buttons: двадцать первая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## pixel-button

- Страница: https://21st.dev/@nextjsshop/components/pixel-button
- Задача: Пиксельная ссылка
- Вывод: Ступенчатый эффект подходит для игрового визуального направления.
- Проверка: Live: проверен hover ссылки Pixel-Tetris; у выбранных слоёв изменение не подтверждено. Код: translate 250 мс steps(2). Переход не выполнялся. Бандл: https://cdn.21st.dev/nextjsshop/pixel-button/default/bundle.1756657821128.html
- Движение подтверждено: нет

## nextjsshop-button

- Страница: https://21st.dev/@nextjsshop/components/nextjsshop-button
- Задача: Ссылка с послойным эффектом
- Вывод: Послойное изменение подписи может создавать эффект появления.
- Проверка: Live: у нескольких слоёв opacity изменилась 1→0 при hover. Код: задержка opacity отдельных слоёв 180 мс; ссылка ведёт на #. Бандл: https://cdn.21st.dev/nextjsshop/nextjsshop-button/default/bundle.1756657616834.html
- Движение подтверждено: да

## pixel-broke-button

- Страница: https://21st.dev/@nextjsshop/components/pixel-broke-button
- Задача: Ссылка с пиксельным эффектом
- Вывод: Дискретные изменения могут подойти для выразительной декоративной ссылки.
- Проверка: Live: при hover opacity одного из слоёв изменилась 1→0. Код: задержки opacity 40 и 120 мс; ссылка ведёт на #. Бандл: https://cdn.21st.dev/nextjsshop/pixel-broke-button/default/bundle.1756658714413.html
- Движение подтверждено: да

## sneaky-button

- Страница: https://21st.dev/@nextjsshop/components/sneaky-button
- Задача: Ссылка с движущимся значком
- Вывод: Появление значка может обозначать переход.
- Проверка: Live: hover изменил opacity значка 0→1 и translate примерно 48→0,64 px. Код: translate 850 мс, после задержки запускается цикл right 850 мс. Бандл: https://cdn.21st.dev/nextjsshop/sneaky-button/default/bundle.1756717693252.html
- Движение подтверждено: да

## animated-arrow-button

- Страница: https://21st.dev/@nextjsshop/components/animated-arrow-button
- Задача: Ссылка с анимированной стрелкой
- Вывод: Изменение графического слоя подчёркивает направление действия.
- Проверка: Live: при hover scale одного из слоёв снизился до 0. Код: переход scale 450 мс; ссылка ведёт на #. Бандл: https://cdn.21st.dev/nextjsshop/animated-arrow-button/default/bundle.1756659517974.html
- Движение подтверждено: да

## arrow-dots-button

- Страница: https://21st.dev/@nextjsshop/components/arrow-dots-button
- Задача: Ссылка с появляющимися точками
- Вывод: Появление точек может сопровождать наведение на навигационное действие.
- Проверка: Live: при hover слой перешёл от scale 0 к примерно 0,92 и сдвинулся на 8 px. Код: scale 400 мс, translate 450 мс с задержкой 290 мс. Бандл: https://cdn.21st.dev/nextjsshop/arrow-dots-button/default/bundle.1756717047903.html
- Движение подтверждено: да
