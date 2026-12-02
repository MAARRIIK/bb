# Buttons: девятнадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## smoky-button

- Страница: https://21st.dev/@lran1028/components/smoky-button
- Задача: Кнопка с дымным эффектом
- Вывод: Для сложного эффекта сохранять понятную подпись и состояние.
- Проверка: Live: кнопка Smoky Button ready получила фокус после клика; измеримого изменения выбранных узлов не выявлено. Код использует canvas и reduced motion отключает CSS переходы; визуальный эффект не просмотрен. Бандл: https://cdn.21st.dev/lran1028/smoky-button/default/bundle.1785748058287-4e102cf6-d1a0-4e9b-81ea-590220a7f12c.html

## launch-button

- Страница: https://21st.dev/@mengto/components/launch-button
- Задача: Акцентная кнопка запуска
- Вывод: Подпись и значок помогают обозначить действие.
- Проверка: Live: проверены hover и click Initialize Launch; подпись осталась прежней. Вычисленный transition 150 мс; код содержит 500-мс переходы. Фактический запуск не проверен. Бандл: https://cdn.21st.dev/mengto/launch-button/default/bundle.1787729014882-15a276eb-7833-4a60-bd13-382bead75e98.html

## progress-fold-button

- Страница: https://21st.dev/@lucasbassetti/components/progress-fold-button
- Задача: Кнопка с отгибающейся поверхностью
- Вывод: Изменение формы может показать наведение, сохраняя область нажатия.
- Проверка: Live: при hover слой перешёл из плоского положения в matrix3d с поворотом около 35°. Код: transform 200 мс, для loading предусмотрен indeterminate progress; загрузка не проверена. Бандл: https://cdn.21st.dev/lucasbassetti/progress-fold-button/default/bundle.1790349927430-5602b042-9b80-438e-9971-ec76000d7ad9.html

## magic-button

- Страница: https://21st.dev/@lucasbassetti/components/magic-button
- Задача: Акцентная кнопка с радужным контуром
- Вывод: Постоянный блик стоит применять выборочно.
- Проверка: Live: слой имеет animation magic-rainbow 2 с infinite, hover изменил transition translate с 600 до 250 мс. Код: background-position 0→200%; реальное действие не проверено. Бандл: https://cdn.21st.dev/lucasbassetti/magic-button/default/bundle.1790349951159-d798497c-bec7-4820-93f9-ed58ca9ef4c0.html

## mask-button

- Страница: https://21st.dev/@lucasbassetti/components/mask-button
- Задача: Кнопка с эффектом маски
- Вывод: Декоративная маска может сопровождать наведение, не изменяя название действия.
- Проверка: Live: hover сменил animation mask-button-out на mask-button-in, при удержании scale 0,96. Код: 700 мс steps(22), переход масштаба 100 мс. Бандл: https://cdn.21st.dev/lucasbassetti/mask-button/default/bundle.1790349980593-692003c6-7bd7-47c2-b681-1b48fa41f802.html

## multi-button

- Страница: https://21st.dev/@lucasbassetti/components/multi-button
- Задача: Группа компактных действий
- Вывод: Раскрывающаяся подпись помогает различать соседние значки.
- Проверка: Live: hover Review изменил transform слоя, после клика снимок показал подпись Review. Код: transform 200 мс и opacity 150 мс; сами действия не проверены. Бандл: https://cdn.21st.dev/lucasbassetti/multi-button/default/bundle.1790349982512-f2d37358-ca6e-4f44-bd1e-8fc43b709ff7.html

## Непроверенные кандидаты

- Flip Button: ссылка на опубликованный бандл не обнаружена. Floating, Help, Border Beam и несколько демо Mengto не показали доступную кнопку в основном документе; исключены.
