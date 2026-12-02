# Buttons: двадцать восьмая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## flow-button

- Страница: https://21st.dev/@tom_ui/components/flow-button
- Задача: Кнопка с бегущей рамкой
- Вывод: Движущийся контур может выделять редкое действие.
- Проверка: Live: hover и click Hello, World! проверены, изменение выбранных узлов не измерено. Код: keyframes dash-flow сдвигает stroke-dashoffset на −10. Движение не подтверждено. Бандл: https://cdn.21st.dev/larsen66/flow-button/default/bundle.1773090683139.html
- Движение подтверждено: нет

## pop-button

- Страница: https://21st.dev/@tom_ui/components/pop-button
- Задача: Кнопка с эффектом нажатия
- Вывод: Сжатие по вертикали создаёт тактильный отклик.
- Проверка: Live: при удержании scale-y=0,95. Код: transition-all 150 мс, active border и scale-y. Бандл: https://cdn.21st.dev/larsen66/pop-button/default/bundle.1773097572670.html
- Движение подтверждено: да

## multi-state-action-button-with-micro-animations

- Страница: https://21st.dev/@themeocean/components/multi-state-action-button-with-micro-animations
- Задача: Кнопка с состояниями операции
- Вывод: Предпросмотр состояний помогает проверить ожидание и успех.
- Проверка: Live: переключатели preview показали Subscribing… disabled и You’re in disabled. Код: layout spring stiffness 500 damping 36, цвета 300 мс; промежуточное движение не измерено, подписка не выполнялась. Бандл: https://cdn.21st.dev/themeocean/multi-state-action-button-with-micro-animations/default/bundle.1794144133192-7d6dd6d1-1591-4a79-ad44-6d38d08f388c.html
- Движение подтверждено: нет

## rich-button

- Страница: https://21st.dev/@tom_ui/components/rich-button
- Задача: Кнопка с градиентом
- Вывод: Мягкое изменение яркости может сопровождать наведение.
- Проверка: Live: hover и click Get Started проверены; движение выбранных узлов не обнаружено. Код: transition filter 200 мс; действие не проверено. Бандл: https://cdn.21st.dev/larsen66/rich-button/default/bundle.1773097670545.html
- Движение подтверждено: нет

## copy-button

- Страница: https://21st.dev/@tom_ui/components/copy-button
- Задача: Копирование
- Вывод: Подтверждать копирование доступным состоянием.
- Проверка: Live: Copy to clipboard→Copied disabled после клика. Код: слой значка имеет переход 200 мс; промежуточное движение и содержимое буфера не проверены. Бандл: https://cdn.21st.dev/larsen66/copy-button/default/bundle.1773078316663.html
- Движение подтверждено: нет

## 8bit-button

- Страница: https://21st.dev/@theorcdev/components/8bit-button
- Задача: Пиксельная игровая кнопка
- Вывод: Оформление в игровом стиле должно сохранять понятную подпись.
- Проверка: Live: проверены hover и click Press Start; измеримого движения выбранных узлов не выявлено. Код содержит стили 8-bit; действие не проверено. Бандл: https://cdn.21st.dev/larsen66/8bit-button/default/bundle.1779965979739.html
- Движение подтверждено: нет

## Непроверенный кандидат

- Win 98 Button: ссылка на опубликованный бандл не обнаружена; исключён из партии.
