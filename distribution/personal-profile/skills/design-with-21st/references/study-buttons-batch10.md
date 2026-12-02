# Buttons: десятая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## button-sign-up-water-effect

- Страница: https://21st.dev/@admin-pstzxid/components/button-sign-up-water-effect
- Задача: Открытие формы регистрации
- Вывод: Переход к форме должен сохранять ясные подписи полей и доступность управления.
- Проверка: Live: Sign Up открыл форму Create Account с подписанными полями. Код: fade-scale-in 450 мс, декоративные пузыри 4,8–6,9 с; форма не отправлялась. Бандл: https://cdn.21st.dev/admin-pstzxid/button-sign-up-water-effect/default/bundle.1794455897868-b3d29686-f919-4ca3-aa28-1575797a6bda.html

## button-sign-in

- Страница: https://21st.dev/@admin-pstzxid/components/button-sign-in
- Задача: Выбор способа входа
- Вывод: После основного действия показать доступные способы входа и путь назад.
- Проверка: Live: Sign In сменил инструкцию на Choose how to sign in, доступны Google, GitHub, X и Email, а также Merge back. Код: reset проявляется за 300 мс; reduced motion сокращает переходы. Вход не выполнялся. Бандл: https://cdn.21st.dev/admin-pstzxid/button-sign-in/default/bundle.1794453718626-8a8558f0-767b-4e5d-8c66-e21e9b98d292.html

## lumen-button

- Страница: https://21st.dev/@anark17r/components/lumen-button
- Задача: Индикация выполнения действия
- Вывод: Сообщать о занятом состоянии рядом с действием.
- Проверка: Live: Continue→Working…, кнопка disabled, статус повторяет Working…. Код: предусмотрены отдельные состояния idle/loading/success и reduced motion; графика WebGL не просматривалась визуально. Бандл: https://cdn.21st.dev/anark17r/lumen-button/default/bundle.1792181124266-ff1dcf64-7dfd-4a32-b4b2-2db97a9ddf0d.html

## button-payment

- Страница: https://21st.dev/@admin-pstzxid/components/button-payment
- Задача: Демонстрация обработки платежа
- Вывод: Показывать состояние обработки и итог в одном сценарии.
- Проверка: Live: Pay→Processing your payment…; код демо использует локальный таймер и генерирует случайный номер, реального платежа нет. Код: reduced motion сокращает анимации; итог визуально не проверен. Бандл: https://cdn.21st.dev/admin-pstzxid/button-payment/default/bundle.1794399800329-bf057176-0d1d-4b1a-80d4-12c567fb80ed.html

## button-new-search

- Страница: https://21st.dev/@admin-pstzxid/components/button-new-search
- Задача: Создание папки из панели
- Вывод: Диалог после кнопки должен сразу давать фокус полю и предотвращать пустое имя.
- Проверка: Live: + New Folder получил expanded, открылся диалог Create Folder с активным полем и disabled кнопкой создания. Код: переход кнопки 300 мс, active scale 0,98; создание не выполнялось. Бандл: https://cdn.21st.dev/admin.pstzxid/button-new-search/default/bundle.1794277787444-0be3afcf-ac2d-4349-8164-9cd7c2891457.html

## copy-plus-dual-copy-button

- Страница: https://21st.dev/@aloksivastava1025/components/copy-plus-dual-copy-button
- Задача: Выбор режима копирования
- Вывод: Разделять текст и текст с изображениями в явно названном меню.
- Проверка: Live: клик Copy раскрыл menu, aria-expanded=true, доступны Text only и Text and images. Код: меню и значки используют CSS переходы, reduced motion отключает их. Копирование не выполнялось. Бандл: https://cdn.21st.dev/aloksivastava1025/copy-plus-dual-copy-button/default/bundle.1794508144755-485a2a17-ba55-47b0-8aa4-21157308d642.html
