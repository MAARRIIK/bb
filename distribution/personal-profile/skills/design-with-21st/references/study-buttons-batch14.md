# Buttons: четырнадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## scramble-link-button

- Страница: https://21st.dev/@hyperiux/components/scramble-link-button
- Задача: Ссылка с меняющимся текстом
- Вывод: Для декоративного текста сохранять стабильное доступное имя ссылки.
- Проверка: Live: ссылка Hover me реагирует на hover и press; снимок сохранил доступное имя. Код: цвет 350 мс, стрелка 300 мс, reduced motion отключает переход. Изменение букв не подтверждено. Бандл: https://cdn.21st.dev/hyperiux/scramble-link-button/default/bundle.1788351183049-e84ac6ea-2b87-405d-91db-b16c382a114f.html

## shiny-button

- Страница: https://21st.dev/@hyperiux/components/shiny-button
- Задача: Акцентная кнопка с переливом
- Вывод: Световой контур можно использовать для одного главного действия.
- Проверка: Live: при hover вторая анимация градиента сменилась с paused на running. Код: циклы 3 и 7,5 с, переход переменных 800 мс; reduced motion отключает анимацию. Бандл: https://cdn.21st.dev/hyperiux/shiny-button/default/bundle.1789551944657-45b85f25-5504-4f3f-84ce-d27c6bb43b8d.html

## link-button

- Страница: https://21st.dev/@hyperiux/components/link-button
- Задача: Ссылка с дополнительной подписью
- Вывод: Ссылка может показывать краткое пояснение к переходу.
- Проверка: Live: проверен hover ссылки Hover me; доступное имя включает описание и URL. Код: переход стрелки 500 мс и декоративные переходы; изменение слоёв в измеренных стилях не подтверждено. Бандл: https://cdn.21st.dev/hyperiux/link-button/default/bundle.1788350398284-ee98112d-6833-47b6-94ee-4094ec015355.html

## metallic-button

- Страница: https://21st.dev/@hyperiux/components/metallic-button
- Задача: Металлическая кнопка
- Вывод: Сложное оформление должно иметь отдельную доступную интерактивную область.
- Проверка: Live: доступна кнопка Get Started, hover и нажатие обработаны. Код использует canvas и анимацию ripple scale 0→4 с исчезновением; визуальный результат не просмотрен, измеримого состояния не выявлено. Бандл: https://cdn.21st.dev/hyperiux/metallic-button/default/bundle.1789554011315-4ae1a1ae-3771-4ff5-9874-0b689b09bbc0.html

## eclipse-button

- Страница: https://21st.dev/@iamsatish4564/components/eclipse-button
- Задача: Кнопка с объёмным hover
- Вывод: Небольшое изменение внутреннего слоя подчёркивает интерактивность.
- Проверка: Live: при hover внутренний слой получил scale 1,02. Код: transition содержимого 400 мс, whileTap scale 0,95. Действие не проверено. Бандл: https://cdn.21st.dev/larsen66/eclipse-button/default/bundle.1767633698039.html

## curtain-button

- Страница: https://21st.dev/@iamsatish4564/components/curtain-button
- Задача: Кнопка со сменой подложки
- Вывод: Сдвиг подложки позволяет сохранить подпись в том же месте.
- Проверка: Live: при hover подложка переместилась с y=38 px к 0, слой текста — к y=−20 px. Код: анимируются подложка и текст, whileTap scale 0,98; точная длительность перехода не определена. Бандл: https://cdn.21st.dev/larsen66/curtain-button/default/bundle.1767626147953.html

## Непроверенные кандидаты

- Arrow Fill Button: демо не показало доступного содержимого. Glitching Button: демо представлено изображением, интерактивная кнопка не выявлена.
