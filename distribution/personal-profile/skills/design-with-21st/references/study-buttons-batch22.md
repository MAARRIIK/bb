# Buttons: двадцать вторая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## frame-button

- Страница: https://21st.dev/@radiumcoders/components/frame-button
- Задача: Кнопка с рамкой
- Вывод: Раздвигающиеся углы могут подчеркнуть наведение.
- Проверка: Live: при hover углы получили смещения ±7 px. Код: transform 300 мс ease-out. Действие не проверено. Бандл: https://cdn.21st.dev/radiumcoders/frame-button/default/bundle.1785372054657-515adc5d-9770-4fe5-a478-3a6716c5e9ea.html
- Движение подтверждено: да

## brutal-button

- Страница: https://21st.dev/@radiumcoders/components/brutal-button
- Задача: Кнопка с выраженной тенью
- Вывод: Сдвиг поверхности и тени делает нажатие ощутимым.
- Проверка: Live: hover translate −2/−2 px, при удержании около +3,9/+3,9 px. Код: переход 200 мс, active translate 4 px и shadow none. Бандл: https://cdn.21st.dev/larsen66/brutal-button/default/bundle.1780070371605.html
- Движение подтверждено: да

## dither-button

- Страница: https://21st.dev/@radiumcoders/components/dither-button
- Задача: Кнопка с пиксельной текстурой
- Вывод: Эффект нажатия должен оставаться видимым поверх текстуры.
- Проверка: Live: при удержании translate-y 2 px и scale 0,99. Код: transition-transform 150 мс, текстура отрисовывается в canvas; визуальный canvas не просмотрен. Бандл: https://cdn.21st.dev/larsen66/dither-button/default/bundle.1780081213960.html
- Движение подтверждено: да

## grid-button

- Страница: https://21st.dev/@radiumcoders/components/grid-button
- Задача: Кнопка с состоянием загрузки
- Вывод: Состояние загрузки стоит сообщать через status.
- Проверка: Live: доступен status Loading, opacity слоя ripple изменялась. Код: dmx-ripple-echo 1,2 с infinite. Завершение загрузки не проверено. Бандл: https://cdn.21st.dev/larsen66/grid-button/default/bundle.1780085632717.html
- Движение подтверждено: да

## ash-burst-button

- Страница: https://21st.dev/@radiumcoders/components/ash-burst-button
- Задача: Декоративная кнопка с частицами
- Вывод: Эффект частиц не должен заменять понятное подтверждение действия.
- Проверка: Live: клик Destroy обработан, снимок сохранил название. Код использует физическую симуляцию частиц; движение визуально не просмотрено и измеримого изменения не подтверждено. Бандл: https://cdn.21st.dev/radiumcoders/ash-burst-button/default/bundle.1790274482463-456601b1-3805-4faf-a229-f2a91efe35b9.html
- Движение подтверждено: нет

## chrome-button

- Страница: https://21st.dev/@radiumcoders/components/chrome-button
- Задача: Кнопка с хромированным бликом
- Вывод: Реакция света и масштаб нажатия дают тактильную обратную связь.
- Проверка: Live: hover изменил opacity блика 0,8→около 0,99; при удержании scale≈0,95. Код: блик 500 мс, нажатие 75 мс. Бандл: https://cdn.21st.dev/larsen66/chrome-button/default/bundle.1780074997272.html
- Движение подтверждено: да
