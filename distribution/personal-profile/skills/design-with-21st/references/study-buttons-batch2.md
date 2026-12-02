# Buttons: вторая партия

Проверено 2 декабря 2026 года: живые переходы в headless Chrome через снимки состояний и вычисленные стили, а также код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## delete-button

- Страница: https://21st.dev/@0xUrvish/components/delete-button
- Задача: Отмена удаления в течение отсчёта
- Вывод: Дать пользователю явную возможность отменить действие после нажатия.
- Проверка: Live: клик Delete Account сменил подпись на Cancel Deletion и показал 10. Код: layout 0,4 с, буквы 0,3 с с задержкой по 5 мс, при нажатии scale 0,95. Дальнейшее удаление не проверено. Бандл: https://cdn.21st.dev/larsen66/delete-button/default/bundle.1773296291854.html

## discover-button

- Страница: https://21st.dev/@0xUrvish/components/discover-button
- Задача: Переключение категории поиска
- Вывод: Показывать выбранную категорию перемещающейся подложкой.
- Проверка: Live: после выбора Favorites подложка и активный цвет появились под ней. Код: общий layoutId bubble, spring bounce 0,19 duration 0,4 с. Промежуточные кадры визуально не просмотрены. Бандл: https://cdn.21st.dev/0xUrvish/discover-button/default/bundle.1773296450853.html

## morph-button

- Страница: https://21st.dev/@arihantcodes_1f7b8c4d/components/morph-button
- Задача: Состояния сохранения
- Вывод: Показывать занятость, успех и возврат к исходному действию.
- Проверка: Live: Save changes → Saving (aria-busy) → Saved → Save changes. Код: демонстрационная операция 1200 мс, нажатие scale 0,97, переход цвета 300 мс; reduced motion отключает перемещение. Бандл: https://cdn.21st.dev/arihantcodes_1f7b8c4d/morph-button/default/bundle.1790144222577-86cc0fca-32a7-4280-9a20-c9636e83b693.html

## loading-button

- Страница: https://21st.dev/@arihantcodes_1f7b8c4d/components/loading-button
- Задача: Индикатор ожидания в кнопке
- Вывод: Отключённая кнопка со спиннером сообщает, что операция продолжается.
- Проверка: Live: у disabled кнопки матрица поворота SVG изменилась за 250 мс. Код CSS: spin 1s linear infinite. В демо нет перехода в успешное состояние. Бандл: https://cdn.21st.dev/larsen66/loading-button/default/bundle.1754491759632.html

## send-button

- Страница: https://21st.dev/@aadixc0de/components/send-button
- Задача: Отправка сообщения и остановка генерации
- Вывод: Заменять действие отправки индикатором ожидания и затем доступной остановкой.
- Проверка: Live: после ввода и отправки кнопка прошла Sending → Stop generating → Send message. Код: переход цвета и масштаба 150 мс, нажатие 100 мс, спиннер 0,8 с; демонстрация локальная. Бандл: https://cdn.21st.dev/aadixc0de/send-button/default/bundle.1794614926926-477a95bc-9580-436d-bffc-0e2c2f8a6551.html

## dictation-button

- Страница: https://21st.dev/@aadixc0de/components/dictation-button
- Задача: Диктовка в поле ввода
- Вывод: Отмечать активное прослушивание и давать остановить его.
- Проверка: Live: после клика Dictate показаны Stop dictation, pressed и Listening. Код: смена значка motion-safe 150 мс; сценарий демо использует автопроигрывание и синтетический текст, настоящая запись и распознавание не проверены. Бандл: https://cdn.21st.dev/aadixc0de/dictation-button/default/bundle.1794606831059-fdff1410-6eb0-40ff-ac58-517c2b3d7d11.html
