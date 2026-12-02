# Buttons: двадцать третья партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## thruster-button

- Страница: https://21st.dev/@radiumcoders/components/thruster-button
- Задача: Кнопка запуска
- Вывод: Краткое уменьшение масштаба может сопровождать нажатие.
- Проверка: Live: во время нажатия измерен scale≈0,998. Код: whileTap scale 0,95, spring stiffness 400 damping 22. Эффект дыма визуально не просмотрен. Бандл: https://cdn.21st.dev/radiumcoders/thruster-button/default/bundle.1792515602492-f178e751-ffe6-4b20-acf2-d77aa6f823e7.html
- Движение подтверждено: да

## highlight-button

- Страница: https://21st.dev/@radiumcoders/components/highlight-button
- Задача: Кнопка с подсветкой указателя
- Вывод: Подсветка может следовать за курсором, сохраняя читаемый текст.
- Проверка: Live: при hover слой подсветки получил transform translate −28/−28 px. Код: transform 100 мс, предусмотрен ripple; нажатие результата не проверено. Бандл: https://cdn.21st.dev/larsen66/highlight-button/default/bundle.1780086421562.html
- Движение подтверждено: да

## minecraft-button

- Страница: https://21st.dev/@radiumcoders/components/minecraft-button
- Задача: Пиксельная игровая кнопка
- Вывод: Сдвиг вниз при нажатии подчёркивает физический характер кнопки.
- Проверка: Live: при удержании translate-y=3 px, после отпускания вернулся. Код: active translate-y 3 px; временная анимация отдельно не задана. Бандл: https://cdn.21st.dev/radiumcoders/minecraft-button/default/bundle.1790554538468-996036be-f55e-45ee-a3f9-0e54be66d2f5.html
- Движение подтверждено: да

## shiny-button

- Страница: https://21st.dev/@radiumcoders/components/shiny-button
- Задача: Акцентная кнопка с бликом
- Вывод: Небольшой сдвиг и масштаб дают быструю обратную связь.
- Проверка: Live: при удержании translate-y=2 px, scale=0,99. Код: transition-all 75 мс. Бандл: https://cdn.21st.dev/larsen66/shiny-button/default/bundle.1780088166159.html
- Движение подтверждено: да

## evilbuttons-troll-button

- Страница: https://21st.dev/@radiumcoders/components/evilbuttons-troll-button
- Задача: Интерактивная кнопка с меняющейся подписью
- Вывод: Игровые эффекты уместны только там, где они не препятствуют действию.
- Проверка: Live: при наведении появился слой с opacity 1 и меняющимся scaleX. Код: смена подписи spring stiffness 420 damping 30; выполнение действия и обратный переход не проверены. Бандл: https://cdn.21st.dev/larsen66/evilbuttons-troll-button/default/bundle.1792019100098-8fcd5a08-897d-42c5-8d4e-e10cf756122c.html
- Движение подтверждено: да

## minimal-button

- Страница: https://21st.dev/@radiumcoders/components/minimal-button
- Задача: Минималистичная кнопка
- Вывод: У спокойного элемента управления должна оставаться ясная реакция на взаимодействие.
- Проверка: Live: проверены hover и click Deploy Doom, измеримого движения выбранных узлов не выявлено. Код: transition-all 150 мс. Реальное действие не проверено. Бандл: https://cdn.21st.dev/larsen66/minimal-button/default/bundle.1780086755135.html
- Движение подтверждено: нет
