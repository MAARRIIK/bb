# Формы: двадцать первая партия

Проверка 2 декабря 2026: шесть OTP/PIN-демо. У первого измерено кольцо фокуса по кадрам; остальные кандидаты. Reduced motion не проверен.

## components/pin-input

- Каталог: https://21st.dev/@azabroflovski/components/pin-input
- Назначение: Код из шести ячеек
- Вывод: Плавное выделение активной ячейки помогает отслеживать фокус, а позиция объявляется в имени.
- Основание и ограничения: Демо https://cdn.21st.dev/azabroflovski/pin-input/default/bundle.1793425065825-96c9a50d-fe9b-4c1d-a89f-87a2b2353e30.html: ввод 1 перевёл фокус на вторую ячейку. Код: focus inset box-shadow 1→2px, transition var(--o-duration) ease; computed duration .16с. По кадрам после клика толщина 1px в 0мс, 1.314px в 60мс, 1.901px в 126мс, 2px в 193мс; время от старта наблюдения. Reduced motion не проверен.

## components/input-otp-controlled

- Каталог: https://21st.dev/@uiable/components/input-otp-controlled
- Назначение: Управляемый код
- Вывод: Текущее значение можно показывать отдельно для проверки контролируемого ввода.
- Основание и ограничения: Демо https://cdn.21st.dev/uiable/input-otp-controlled/default/bundle.1789820016404-b1994b45-fb96-4086-ac8c-eb15f0d9040e.html: ввод 1234 показал You entered: 1234. Код просмотрен, движение не измерено; поле без доступного имени в snapshot. Кандидат.

## components/otp-input-component

- Каталог: https://21st.dev/@uniquesonu/components/otp-input-component
- Назначение: Подтверждение аккаунта
- Вывод: После цифры переносить фокус на следующую позицию.
- Основание и ограничения: Демо https://cdn.21st.dev/uniquesonu/otp-input-component/default/bundle.1758626395641.html: ввод 1 переместил фокус на следующую ячейку. Код просмотрен, движение не измерено; ячейки без доступных имён. Кандидат.

## components/otp-input-verification

- Каталог: https://21st.dev/@uvain/components/otp-input-verification
- Назначение: Код с повторной отправкой
- Вывод: Обратный отсчёт повторной отправки должен быть видим и понятен.
- Основание и ограничения: Демо https://cdn.21st.dev/uvain/otp-input-verification/default/bundle.1791133507800-f37067cf-036f-4372-84f5-122cd255ec2b.html: Verification code принял 1234, счётчик Resend уменьшился. Код просмотрен, движение не измерено; кандидат.

## components/pin-input

- Каталог: https://21st.dev/@anubra266/components/pin-input
- Назначение: Ввод четырёхзначного PIN
- Вывод: Проверить корректность доступных имён ячеек с момента первого рендера.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/pin-input/default/bundle.1756242175982.html: ввод первой цифры перевёл фокус на вторую; начальные имена ошибочно сообщали 1 of 0, после ввода 1 of 4. Код просмотрен, движение не измерено; кандидат.

## components/one-time-password-sign-in-card

- Каталог: https://21st.dev/@ahmedmayara/components/one-time-password-sign-in-card
- Назначение: Карточка входа по одноразовому паролю
- Вывод: Поле кода должно иметь явную подпись и понятные действия продолжения и повтора.
- Основание и ограничения: Демо https://cdn.21st.dev/ahmedmayara/one-time-password-sign-in-card/default/bundle.1755650618098.html: Code принял 1234, форма не отправлялась. Код просмотрен, движение не измерено; кандидат.

