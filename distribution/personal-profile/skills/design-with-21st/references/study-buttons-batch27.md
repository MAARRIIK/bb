# Buttons: двадцать седьмая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## expanding-arrow-button

- Страница: https://21st.dev/@starc007/components/expanding-arrow-button
- Задача: Кнопка с раскрывающимися стрелками
- Вывод: Последовательное появление стрелок может подчеркнуть основное действие.
- Проверка: Live: при hover слой изменил opacity 0→0,52 и translate −6→−2,87 px. Код: spring stiffness 500 damping 30; действие не проверено. Бандл: https://cdn.21st.dev/starc007/expanding-arrow-button/default/bundle.1790061845811-23b1926f-d08e-4235-bd7d-7c692f090389.html
- Движение подтверждено: да

## be-ui-button

- Страница: https://21st.dev/@starc007/components/be-ui-button
- Задача: Набор кнопок и вариантов
- Вывод: Единая система размеров и состояний упрощает использование.
- Проверка: Live: проверен hover и click Continue; измеримого движения выбранных узлов не выявлено. Код: ripple 1,6 с и spring stiffness 500 damping 30, ripple не проверен. Бандл: https://cdn.21st.dev/larsen66/be-ui-button/default/bundle.1782386568751.html
- Движение подтверждено: нет

## hold-action-button

- Страница: https://21st.dev/@starc007/components/hold-action-button
- Задача: Подтверждение удержанием
- Вывод: Заполняемый индикатор позволяет отменить действие ранним отпусканием.
- Проверка: Live: при удержании слой изменил transform, через 2 с демо сообщило Action confirmed. Код: holdDuration 1600 мс, spring stiffness 500 damping 30. Бандл: https://cdn.21st.dev/starc007/hold-action-button/default/bundle.1790072016359-0bc49861-dcaa-4faa-ae0c-d9525b4b7e30.html
- Движение подтверждено: да

## slide-action-button

- Страница: https://21st.dev/@starc007/components/slide-action-button
- Задача: Подтверждение перетаскиванием
- Вывод: Отдельное подтверждённое состояние делает результат жеста понятным.
- Проверка: Live: при удержании scale≈0,94, перетаскивание дало Confirmed. Код: spring stiffness 500 damping 30; клавиатура не проверена. Бандл: https://cdn.21st.dev/starc007/slide-action-button/default/bundle.1790062712033-44b53f0f-209c-4e7a-8178-e2a6c9f7d3d8.html
- Движение подтверждено: да

## pixel-dissolve-button

- Страница: https://21st.dev/@systra-tools/components/pixel-dissolve-button
- Задача: Кнопка с пиксельным переходом
- Вывод: Изменение подписи может показать детали до действия.
- Проверка: Live: при hover opacity пиксельного слоя увеличилась с 0 до 0,26, подпись стала 12.4 MB, zip. Код: opacity пикселей с линейной задержкой; файл не скачивался. Бандл: https://cdn.21st.dev/leonie.roesmann/pixel-dissolve-button/default/bundle.1795982115567-6e0cc6f7-ebf6-44d0-b551-79f0321a0c80.html
- Движение подтверждено: да

## button-metallic

- Страница: https://21st.dev/@starc007/components/button-metallic
- Задача: Кнопка с металлическим бликом
- Вывод: Эффект поверхности должен дополнять понятное действие.
- Проверка: Live: проверены hover и click Continue; измеримого изменения выбранных узлов не выявлено. Код: слой блика анимирует x до 310% и использует spring stiffness 500 damping 30; визуально не проверен. Бандл: https://cdn.21st.dev/starc007/button-metallic/default/bundle.1790061908560-57aff3bd-44b1-49e0-8739-e41e3e46f4ac.html
- Движение подтверждено: нет
