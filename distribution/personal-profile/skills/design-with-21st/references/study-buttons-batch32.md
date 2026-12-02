# Buttons: тридцать вторая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## oyna-button

- Страница: https://21st.dev/@azabroflovski/components/oyna-button
- Задача: Набор вариантов кнопок
- Вывод: Различать уровни действия в единой системе.
- Проверка: Live: Primary, Secondary, Soft, Ghost; Primary проверен hover и click, изменение transform не измерено. Код: цвет и filter 160 мс; reduced motion обнуляет длительность. Бандл: https://cdn.21st.dev/azabroflovski/oyna-button/default/bundle.1793432337663-b62abbda-002b-4546-8602-2033402aa04d.html
- Движение подтверждено: нет

## button-1

- Страница: https://21st.dev/@beratberkayg/components/button-1
- Задача: Кнопка с градиентным свечением
- Вывод: Градиентный ореол выделяет ссылку.
- Проверка: Live: Explore CAT UI получает active после клика по ref; hover и движение не измерены. Код: ссылка transition-all 200 мс, hover translateY −0,5 шага Tailwind; у ореола group-hover opacity 100%. Бандл: https://cdn.21st.dev/beratberkayg/button-1/default/bundle.1755210837267.html
- Движение подтверждено: нет

## animated-gradient-button

- Страница: https://21st.dev/@chowlol202/components/animated-gradient-button
- Задача: Анимированная градиентная кнопка
- Вывод: Сочетать небольшой наклон с градиентным бликом.
- Проверка: Live: hover показал промежуточную 3D-матрицу и scale 1,1 дочернего слоя. Код: hover scale 1,02 rotateX −2, tap .98 и 2 градуса, spring stiffness 400 damping 10; блик за 1,5 с с паузой 3 с. Бандл: https://cdn.21st.dev/chowlol202/animated-gradient-button/default/bundle.1753749892290.html
- Движение подтверждено: да

## fz-button

- Страница: https://21st.dev/@chrisdalbano/components/fz-button
- Задача: Кнопка сборки
- Вывод: Вертикальный сдвиг делает состояние нажатия различимым.
- Проверка: Live: Create build hover y −1 px, при нажатии y около +1 px. Код: transform и фон 160 мс, тень 320 мс, easing cubic-bezier(.16,1,.3,1). Сборка не проверена. Бандл: https://cdn.21st.dev/chrisdalbano/fz-button/default/bundle.1792644706662-f445429f-cd33-4cb4-87f7-0edf935a257f.html
- Движение подтверждено: да

## button-group

- Страница: https://21st.dev/@clevision/components/button-group
- Задача: Кнопка с количеством
- Вывод: Добавлять контекст действия рядом с ним.
- Проверка: Live: Download и счётчик 15k, hover и click проверены; движение выбранных узлов не измерено. Вычисленный transition-colors 150 мс. Скачивание не проверено. Бандл: https://cdn.21st.dev/larsen66/button-group/default/bundle.1760455322557.html
- Движение подтверждено: нет

## buttons

- Страница: https://21st.dev/@clevision/components/buttons
- Задача: Базовая кнопка
- Вывод: Сохранять ясную подпись и стандартное состояние фокуса.
- Проверка: Live: Button проверен hover и click; движение не измерено. Вычисленный transition-colors 150 мс; назначение клика не проверено. Бандл: https://cdn.21st.dev/larsen66/buttons/default/bundle.1760427556629.html
- Движение подтверждено: нет

## Непроверенные кандидаты

- BundUI Button, Floating Button, Magnetic Button и Status Cycle Button: ссылка на опубликованный бандл не обнаружена; исключены.
