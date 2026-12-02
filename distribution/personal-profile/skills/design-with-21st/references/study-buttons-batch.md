# Buttons: изучение опубликованных бандлов

Проверено 2 декабря 2026 года: код опубликованных HTML-бандлов; для трёх указанных ниже компонентов дополнительно проверены живые демо в headless Chrome через наблюдение состояний и вычисленных стилей. Клавиатурное поведение в браузере, совместимость и лицензия не проверены. Перед использованием проверить исходный компонент, лицензию и зависимости.

## buttons-ripple

- Страница: https://21st.dev/@ai2/components/buttons-ripple
- Задача: Обратная связь при нажатии
- Вывод: Волна начинается в точке указателя; для reduced motion предусмотрено отключение.
- Код: RippleButton: onPointerDown, круг 0→260 px и opacity→0 за 0,62 с; рядом Echo, Sonar, Ping, Flash. Бандл: https://cdn.21st.dev/ai2/buttons-ripple/default/bundle.1788863667940-95e05c6b-82ab-4823-98f0-44934d60024e.html

## multi-type-ripple-buttons

- Страница: https://21st.dev/@jahed/components/multi-type-ripple-buttons
- Задача: Разные варианты отклика нажатия
- Вывод: Выбирать эффект по роли кнопки и сохранять текст над анимацией.
- Код: RippleButton: onClick, rippleDuration=600 мс; слой текста с z-index; варианты hover и hoverborder. Бандл: https://cdn.21st.dev/easemize/multi-type-ripple-buttons/default/bundle.1748083166439.html

## theme-toggle-buttons

- Страница: https://21st.dev/@minhxthanh/components/theme-toggle-buttons
- Задача: Переключение визуальной темы
- Вывод: Морфинг значка может показать смену состояния, но реальное подключение к теме нужно проверить.
- Код: Локальный boolean переключается onClick; SVG вращается на −180° за 0,35 с; active:scale-95. Бандл: https://cdn.21st.dev/minhxthanh/theme-toggle-buttons/default/bundle.1785530901963-9042c57d-d366-4305-879a-45dd5239772a.html

## primitives-buttons-liquid

- Страница: https://21st.dev/@odysseyui/components/primitives-buttons-liquid
- Задача: Акцентная кнопка с наведением
- Вывод: Заполнение фона может сопровождать наведение; сравнить контраст текста в обоих состояниях.
- Код: LiquidButton: hover scale 1,05, tap 0,95; градиент меняет размеры, параметр delay 0,3 с. Бандл: https://cdn.21st.dev/odysseyui/primitives-buttons-liquid/default/bundle.1788841131374-6e77927a-f3b8-412b-a669-2044432b9a31.html

## evilbuttons-3d-button

- Страница: https://21st.dev/@radiumcoders/components/evilbuttons-3d-button
- Задача: Тактильный эффект нажатия
- Вывод: Раздельное движение поверхности и основания создаёт ощущение глубины.
- Код: Motion-кнопка: поверхность y −2 на hover и +6 на tap, основание +1/−1; spring stiffness 620, damping 32. Бандл: https://cdn.21st.dev/larsen66/evilbuttons-3d-button/default/bundle.1792019162087-e54af5fb-0edc-405c-8556-d03485a78ce0.html
- Живое демо: при наведении вычисленные смещения основания/поверхности +1/−2 px, при нажатии −1/+6 px, после отпускания вернулись к +1/−2; локальный статус подтвердил действие.

## evilbuttons-doubt-button

- Страница: https://21st.dev/@radiumcoders/components/evilbuttons-doubt-button
- Задача: Многошаговое подтверждение
- Вывод: Для опасного действия показывать прогресс и удерживать ширину при смене подписи; множество подтверждений может мешать.
- Код: Каждый click повышает шаг до onConfirm; ширина зарезервирована самой длинной подписью; shake 0,3 с, success reset 1600 мс. Бандл: https://cdn.21st.dev/larsen66/evilbuttons-doubt-button/default/bundle.1792019433498-0f02838b-3c3e-4081-b4ca-89fede731c35.html

## evilbuttons-evil-eye-button

- Страница: https://21st.dev/@radiumcoders/components/evilbuttons-evil-eye-button
- Задача: Декоративная акцентная кнопка
- Вывод: Реакция иллюстрации на указатель может поддержать характер продукта, но не должна скрывать назначение.
- Код: Pointer enter/leave меняют focusTarget, click запускает blink; периодическое мигание с таймером 2,8–7 с. Бандл: https://cdn.21st.dev/larsen66/evilbuttons-evil-eye-button/default/bundle.1792019040372-a3567c64-cbc8-4995-966f-3c55c0bdaf52.html

## evilbuttons-hold-button

- Страница: https://21st.dev/@radiumcoders/components/evilbuttons-hold-button
- Задача: Подтверждение удержанием
- Вывод: Заполняемый прогресс делает длительное подтверждение понятным; проверить доступность и отмену удержания.
- Код: В бандле pointer capture, pointerup/cancel и Space/Enter keydown/keyup; aria-live и data-state. Бандл: https://cdn.21st.dev/larsen66/evilbuttons-hold-button/default/bundle.1792019371938-d9634624-66b8-4098-90d7-355ad5e5cd92.html
- Живое демо: при удержании ширина заполнения последовательно выросла примерно 4%, 40%, 86%, затем 100%; состояние сменилось holding → success, подпись — на Deleted.

## evilbuttons-morph-status-button

- Страница: https://21st.dev/@radiumcoders/components/evilbuttons-morph-status-button
- Задача: Статус асинхронного действия
- Вывод: Держать статус рядом с действием и резервировать ширину для длинной подписи.
- Код: Promise переводит idle→loading→success/error; loading отключает кнопку, aria-busy; resetAfter=1800 мс. Бандл: https://cdn.21st.dev/larsen66/evilbuttons-morph-status-button/default/bundle.1792019493989-20a09e73-6caa-4171-9cf4-d22bf18b3e9a.html
- Живое демо: после клика наблюдались loading (Working…, disabled), success (Done), затем idle (Save changes); статус подтвердил локальное действие.

## evilbuttons-reveal-button

- Страница: https://21st.dev/@radiumcoders/components/evilbuttons-reveal-button
- Задача: Временное раскрытие скрытого значения
- Вывод: Режим удержания скрывает содержимое при отпускании или потере фокуса; также доступен toggle.
- Код: Hold использует pointerdown/up/leave, blur и Space/Enter; aria-pressed, aria-live и data-state. Бандл: https://cdn.21st.dev/larsen66/evilbuttons-reveal-button/default/bundle.1792019431487-f1960a35-ee7d-4e38-b69f-cc91ff6bab76.html

## Непроверенные кандидаты

- Extruded Buttons: опубликованный ответ бандла не дал доступного кода компонента; движение не подтверждено.
- Clevision Buttons: бандл содержит базовую кнопку с вариантами, но выбранное демо не подтвердило отдельную анимацию; исключено из проверенной подборки.
