# Buttons: восемнадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## joly-button

- Страница: https://21st.dev/@johuniq/components/joly-button
- Задача: Кнопка с мягким увеличением
- Вывод: Небольшой масштаб и проявление слоя дают обратную связь на hover.
- Проверка: Live: hover установил scale 1,02 и opacity слоя 0→1. Код: spring stiffness 400 damping 17, слой opacity 300 мс; действие не проверено. Бандл: https://cdn.21st.dev/larsen66/joly-button/demos/default/bundle.1773244565425.html

## sketch-button

- Страница: https://21st.dev/@kanchanasw/components/sketch-button
- Задача: Кнопка с рисованным оформлением
- Вывод: Рисованный контур можно сочетать с обычными состояниями кнопки.
- Проверка: Live: проверены hover и click Sketch me, подпись осталась прежней. Код: для loading предусмотрен spinner rotation 360° за 900 мс; loading и визуальный контур не проверены. Бандл: https://cdn.21st.dev/kanchanasw/sketch-button/default/bundle.1792149091064-cdf0cbc3-7282-438e-b80f-476909df4d3b.html

## dash-button

- Страница: https://21st.dev/@kevingirelli/components/dash-button
- Задача: Кнопка с пунктирным контуром
- Вывод: Пунктир может проявлять границу при наведении.
- Проверка: Live: при hover opacity слоя изменилась 0→1. Код: opacity 200 мс, keyframes dash-march сдвигает stroke-dashoffset на −8 px; движение линии отдельно не измерено. Бандл: https://cdn.21st.dev/kevingirelli/dash-button/default/bundle.1791033387192-4089f773-f8f0-4999-b06b-5e1adfee89a3.html

## glass-logo-button

- Страница: https://21st.dev/@kedhareswer/components/glass-logo-button
- Задача: Кнопка-логотип
- Вывод: Нажатие и наведение можно показать сдвигом и масштабом.
- Проверка: Live: hover scale около 1,016 и y≈−2,19 px; при удержании scale 0,95 и y=1 px. Код: transform 450 мс, active 120 мс; reduced motion выключает transform. Бандл: https://cdn.21st.dev/kedhareswer/glass-logo-button/default/bundle.1795708149407-6e027ecf-d031-458b-ad2f-b061f2cf8b22.html

## toggle-button

- Страница: https://21st.dev/@jolbol1/components/toggle-button
- Задача: Переключение форматирования
- Вывод: Доступное имя и aria-pressed показывают состояние форматирования.
- Проверка: Live: Toggle italic после клика получил pressed. Код: transition-colors; вычисленная длительность 150 мс. Применение форматирования не проверено. Бандл: https://cdn.21st.dev/larsen66/toggle-button/default/bundle.1754513833592.html

## liquid-metal-button

- Страница: https://21st.dev/@johuniq/components/liquid-metal-button
- Задача: Металлическая кнопка
- Вывод: Графический эффект должен иметь отдельную доступную область действия.
- Проверка: Live: доступная кнопка Get Started получила фокус после клика. Код: transform transition 800 мс и width/height 400 мс, ripple scale 0→4. Canvas и фактическое движение не просмотрены. Бандл: https://cdn.21st.dev/larsen66/liquid-metal-button/demos/default/bundle.1773244704587.html

## Непроверенный кандидат

- Interfaces Button: демо не показало доступного содержимого; исключён из партии.
