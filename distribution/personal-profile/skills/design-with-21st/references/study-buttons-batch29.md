# Buttons: двадцать девятая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## button-animated

- Страница: https://21st.dev/@uiable/components/button-animated
- Задача: Кнопка с заливкой
- Вывод: Раскрывающаяся заливка выделяет наведение.
- Проверка: Live: hover изменил scaleX слоя с 0 до 1; click проверен. Код: scaleX 0→1, 350 мс, easing [.25,1,.5,1]; переход цвета 300 мс. Промежуточные кадры не измерены. Бандл: https://cdn.21st.dev/uiable/button-animated/default/bundle.1790059954686-14f2aead-2d46-4da2-b5ca-557d10c4db3c.html
- Движение подтверждено: нет

## button-animated-gradient

- Страница: https://21st.dev/@uiable/components/button-animated-gradient
- Задача: Градиентная кнопка
- Вывод: Заливка, текст и стрелка могут двигаться согласованно.
- Проверка: Live: hover показал промежуточный scaleX 0,686, текст x 3,21 и стрелку x 1,59. Код: заливка 300 мс easing [.16,1,.3,1], текст x 4→0 и стрелка x 0→8 за 400 мс easeOut. Бандл: https://cdn.21st.dev/uiable/button-animated-gradient/default/bundle.1790059780346-bca0a0e0-ee3c-4525-b107-ce53be393398.html
- Движение подтверждено: да

## button-copy

- Страница: https://21st.dev/@uiable/components/button-copy
- Задача: Копирование ссылки
- Вывод: Подтверждать действие сменой значка и доступного имени.
- Проверка: Live: после клика Copy Link→Copied. Код: смена значков opacity 0→1 и scale .5→1 за 150 мс. Промежуточные кадры и содержимое буфера не проверены. Бандл: https://cdn.21st.dev/uiable/button-copy/default/bundle.1789863178850-e3d5ed13-d416-455f-b77a-1a41eef860e1.html
- Движение подтверждено: нет

## button-group-input

- Страница: https://21st.dev/@uiable/components/button-group-input
- Задача: Поле поиска с кнопкой
- Вывод: Объединять поле и действие в компактную группу.
- Проверка: Live: поле Search и кнопка Search, hover и click проверены; изменение движения не измерено. Результаты поиска и ввод не проверены. Бандл: https://cdn.21st.dev/uiable/button-group-input/default/bundle.1788841457796-a36ebc9f-fa9a-4c3d-9833-69719ceea8a0.html
- Движение подтверждено: нет

## button-group-popover

- Страница: https://21st.dev/@uiable/components/button-group-popover
- Задача: Кнопка с дополнительной панелью
- Вывод: Дополнительное действие можно вынести в соседнюю кнопку.
- Проверка: Live: Open Popover раскрывает диалог с полем Task Description. Код панели содержит duration-100 и slide-in; промежуточное движение не измерено, отправка и клавиатура не проверены. Бандл: https://cdn.21st.dev/uiable/button-group-popover/default/bundle.1788990568024-b8a72634-207f-4e58-9fa9-e2b93355faf1.html
- Движение подтверждено: нет

## kbd-button

- Страница: https://21st.dev/@uiable/components/kbd-button
- Задача: Кнопка с подсказкой клавиши
- Вывод: Отображать сочетание рядом с основным действием.
- Проверка: Live: Accept ⏎; hover и click проверены, изменение движения не измерено. Код transition-colors 150 мс; сама клавиша не проверена. Бандл: https://cdn.21st.dev/uiable/kbd-button/default/bundle.1788850464949-58759bc0-4473-441e-bdb3-86fcc4504479.html
- Движение подтверждено: нет
