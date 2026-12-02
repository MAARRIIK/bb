# Buttons: тридцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## button-1

- Страница: https://21st.dev/@abishek1512/components/button-1
- Задача: Рамка с вращающимся градиентом
- Вывод: Движущийся контур добавляет акцент вокруг действия.
- Проверка: Live: Button получает active после клика по доступному ref; измерение hover не удалось, поскольку роль задана div. Код: rotatingGradient с анимацией 3 с linear infinite, псевдоэлемент opacity 300 мс linear. Промежуточное движение не измерено. Бандл: https://cdn.21st.dev/abishek1512/button-1/default/bundle.1747165655381.html
- Движение подтверждено: нет

## cue-glossy-slider-call-button

- Страница: https://21st.dev/@aloksivastava1025/components/cue-glossy-slider-call-button
- Задача: Кнопка записи на звонок
- Вывод: Глянцевый ползунок может сопровождать основной призыв.
- Проверка: Live: Book a call получает active после клика по ref; hover и движение не измерены. Код: ширина slider 650 мс cubic-bezier(.22,1,.36,1), opacity и transform 350–600 мс; есть отключение transition для reduced motion. Назначение клика не проверено. Бандл: https://cdn.21st.dev/larsen66/cue-glossy-slider-call-button/default/bundle.1794427387283-bdf04aee-2af8-4794-8612-883d0cc936f5.html
- Движение подтверждено: нет

## glossy-slider-call-button

- Страница: https://21st.dev/@aloksivastava1025/components/glossy-slider-call-button
- Задача: Кнопка записи на звонок
- Вывод: Сочетать иконку и подпись в одном крупном действии.
- Проверка: Live: Book a call получает active после клика по ref; hover и движение не измерены. Код: ширина slider 650 мс cubic-bezier(.22,1,.36,1), opacity и transform 350–600 мс; есть отключение transition для reduced motion. Назначение клика не проверено. Бандл: https://cdn.21st.dev/aloksivastava1025/glossy-slider-call-button/default/bundle.1794160563302-f3683464-2d88-422b-8e73-7c29b2a8ba00.html
- Движение подтверждено: нет

## button

- Страница: https://21st.dev/@alwkala/components/button
- Задача: Набор вариантов кнопки
- Вывод: Использовать общую структуру для primary, secondary, outline, ghost, link и destructive.
- Проверка: Live: перечисленные варианты видны; Primary проверен hover и click, изменение transform не измерено. Код: background-color, color, border-color и filter по 150 мс. Бандл: https://cdn.21st.dev/alwkala/button/default/bundle.1794448156484-07c8c679-c8c8-411e-a5a0-80140d36a6c1.html
- Движение подтверждено: нет

## button-ant

- Страница: https://21st.dev/@antdesign/components/button-ant
- Задача: Варианты Ant Design
- Вывод: Сопоставить тип действия с визуальной иерархией.
- Проверка: Live: Primary, Default, Dashed, Text, Link; Primary проверен hover и click, изменение transform не измерено. Код библиотеки содержит wave box-shadow 400 мс; сам эффект не измерен. Бандл: https://cdn.21st.dev/larsen66/button-ant/default/bundle.1758087548160.html
- Движение подтверждено: нет

## base-button

- Страница: https://21st.dev/@arihantcodes_1f7b8c4d/components/base-button
- Задача: Ожидание в кнопке
- Вывод: Отключённое действие и спиннер сообщают о работе.
- Проверка: Live: Please wait disabled, матрица вращения SVG изменилась в последовательных замерах; animation 1s linear infinite spin. Код применяет animate-spin. Завершение операции не проверено. Бандл: https://cdn.21st.dev/arihantcodes_1f7b8c4d/base-button/default/bundle.1788804291240-caf1d416-6400-4be0-b15e-45c400ba6d1a.html
- Движение подтверждено: да

## Непроверенные кандидаты

- Extruded Buttons и Magnetic Button от 21st: бандлы вернули вложенную страницу без доступной кнопки; исключены.
