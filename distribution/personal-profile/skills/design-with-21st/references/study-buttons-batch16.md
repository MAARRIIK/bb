# Buttons: шестнадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## subtle-button

- Страница: https://21st.dev/@jatin-yadav05/components/subtle-button
- Задача: Декоративная акцентная кнопка
- Вывод: Пульсация может привлекать внимание, но постоянное движение требует осторожного применения.
- Проверка: Live: слои ping и pulse меняли scale и opacity, при hover масштаб слоя приблизился к 1,1. Код: оба цикла 2 с infinite, переход 500 мс. Действие не проверено. Бандл: https://cdn.21st.dev/jatin-yadav05/subtle-button/default/bundle.1751214526444.html

## apple-tahoe-liquid-glass-button

- Страница: https://21st.dev/@jahed/components/apple-tahoe-liquid-glass-button
- Задача: Стеклянная кнопка на интерактивной поверхности
- Вывод: Эффект стекла должен сохранять отдельное доступное действие.
- Проверка: Live: доступна кнопка Generate; проверены hover и нажатие, измеримого изменения выбранных узлов не выявлено. Код: положение управляется spring damping 25 stiffness 150 mass 0,5. Визуальный эффект не просмотрен. Бандл: https://cdn.21st.dev/jahed/apple-tahoe-liquid-glass-button/default/bundle.1792084888992-99691ae2-a52d-4bf4-a454-ae9d67bede9f.html

## cyber-button

- Страница: https://21st.dev/@jahed/components/cyber-button
- Задача: Акцентная кнопка со стрелкой
- Вывод: Движение стрелки может подчёркивать переход.
- Проверка: Live: проверены hover и нажатие Continue; измеримого изменения выбранных узлов не выявлено. Код: transition тени и transform 300 мс, стрелка сдвигается на hover. Переход не проверен. Бандл: https://cdn.21st.dev/jahed/cyber-button/default/bundle.1789311748796-4c9f3b08-88e7-4365-a722-8bba330c498b.html

## glass-button

- Страница: https://21st.dev/@jahed/components/glass-button
- Задача: Стеклянная кнопка
- Вывод: Краткое уменьшение масштаба помогает показать реакцию на наведение.
- Проверка: Live: при hover Small получил transform scale 0,975. Код: transition all 400 мс cubic-bezier(0.25,1,0.5,1). Действие не проверено. Бандл: https://cdn.21st.dev/jahed/glass-button/default/bundle.1789569055360-f72ffc45-8dd1-4ff7-9faa-fa819fed20bc.html

## material-design-3-button

- Страница: https://21st.dev/@jahed/components/material-design-3-button
- Задача: Нажатие с изменением формы
- Вывод: Изменение радиуса и ripple подчёркивают нажатие без смены подписи.
- Проверка: Live: при удержании Default радиус изменился с 20 до примерно 7,4 px. Код: переход формы 300 мс, ripple opacity 105 мс при появлении и 375 мс при исчезновении. Бандл: https://cdn.21st.dev/easemize/material-design-3-button/default/bundle.1776452277005.html

## shader-button

- Страница: https://21st.dev/@jahed/components/shader-button
- Задача: Кнопка с анимированным фоном
- Вывод: Постоянный эффект подходит для редкого акцента; оценить стоимость и отвлечение.
- Проверка: Live: матрицы градиентных слоёв менялись, вычислены циклы 15,9, 26,4 и 17,8 с. Код: rotate-anim infinite, текстовая подсветка пульсирует 5 с. Визуальный результат не просмотрен. Бандл: https://cdn.21st.dev/easemize/shader-button/default/bundle.1787284836553-004a15ba-107b-4cf2-bfa9-c8cc942c5761.html

## Непроверенный кандидат

- Hover Glow Button: доступная кнопка в демо не появилась; исключён из партии.
