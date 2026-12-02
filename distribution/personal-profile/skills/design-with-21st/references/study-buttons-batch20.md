# Buttons: двадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## tweenly-shine-button

- Страница: https://21st.dev/@mirukullacode/components/tweenly-shine-button
- Задача: Кнопка с бликом
- Вывод: Умеренный блик выделяет главное действие.
- Проверка: Live: при hover матрица слоя изменилась, opacity блика выросла с 0 до 0,13. Код: переход блика 700 мс, вращение слоя по кругу. Кадры не просмотрены. Бандл: https://cdn.21st.dev/mirukullacode/tweenly-shine-button/default/bundle.1792497949691-133e19e3-e18a-4e76-a966-428ec9c06ae7.html
- Движение подтверждено: да

## motion-dots-morph-button

- Страница: https://21st.dev/@motiondotdev/components/motion-dots-morph-button
- Задача: Открытие меню
- Вывод: Значок и доступное состояние должны одновременно сообщать об открытии.
- Проверка: Live: hover scale 1,05, клик Open menu→Close menu и pressed=true. Код: morph SVG с spring stiffness 170 damping 26. Промежуточные кадры значка не просмотрены. Бандл: https://cdn.21st.dev/larsen66/motion-dots-morph-button/default/bundle.1787003846097-68432b72-d983-4a4b-8da7-f476c344bf5a.html
- Движение подтверждено: да

## motion-floating-action-button

- Страница: https://21st.dev/@motiondotdev/components/motion-floating-action-button
- Задача: Раскрывающаяся группа действий
- Вывод: Группу вторичных действий можно показать по нажатию.
- Проверка: Live: hover scale 1,05; клик показал Camera, Image, File, Edit и Close menu. Код: spring stiffness 500 damping 30 и 400/22. Промежуточное движение меню не просмотрено. Бандл: https://cdn.21st.dev/larsen66/motion-floating-action-button/default/bundle.1787004203368-ac5ae53c-5ee4-454f-8472-0d41013a9a13.html
- Движение подтверждено: да

## motion-copy-button

- Страница: https://21st.dev/@motiondotdev/components/motion-copy-button
- Задача: Копирование
- Вывод: Подтверждать успешное копирование рядом с исходной кнопкой.
- Проверка: Live: hover scale 1,05; после клика появилось Copied!. Код: цвет 200 мс, spring stiffness 260 damping 18, сброс 2000 мс. Содержимое буфера не проверено. Бандл: https://cdn.21st.dev/larsen66/motion-copy-button/default/bundle.1787003793040-20401eb4-1f79-4fb1-9e87-5837770d1e5b.html
- Движение подтверждено: да

## motion-create-button

- Страница: https://21st.dev/@motiondotdev/components/motion-create-button
- Задача: Меню создания
- Вывод: Одно действие может раскрывать типы создаваемых объектов.
- Проверка: Live: клик Create new открыл Project, Notebook, Notes и Goal. Код: spring stiffness 240 damping 23, clipPath 300 мс и stagger 50 мс. Промежуточное движение не подтверждено. Бандл: https://cdn.21st.dev/larsen66/motion-create-button/default/bundle.1787003819503-2fb17dbf-5b5c-4b97-99ce-b3bf4ae9a73c.html
- Движение подтверждено: нет

## tweenly-slide-button

- Страница: https://21st.dev/@mirukullacode/components/tweenly-slide-button
- Задача: Подтверждение перетаскиванием
- Вывод: Показывать окончательное состояние и обеспечивать альтернативу жесту.
- Проверка: Live: перетаскивание slider привело к Confirmed. Код: смена значка spring stiffness 500 damping 30. Промежуточное движение и клавиатура не проверены. Бандл: https://cdn.21st.dev/mirukullacode/tweenly-slide-button/default/bundle.1792498412162-8fd9100d-5009-430a-b13c-87c1cc06d47d.html
- Движение подтверждено: нет

## Непроверенные кандидаты

- Пять первоначальных кандидатов не предоставили ссылку на опубликованный бандл; исключены.
