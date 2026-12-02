# Формы: восемнадцатая партия

Проверка 2 декабря 2026: шесть OTP-демо. У первого движение измерено computed styles по кадрам; остальные кандидаты. Reduced motion не проверен.

## components/otp-input

- Каталог: https://21st.dev/@pmalay694/components/otp-input
- Назначение: Код подтверждения с анимированными цифрами
- Вывод: Короткий подъём цифры может подтвердить ввод, если он не задерживает переход фокуса.
- Основание и ограничения: Демо https://cdn.21st.dev/pmalay694/otp-input/default/bundle.1793989921295-47d21e25-b5cb-49a3-8638-523be00e990a.html: ввод 1 переместил фокус на вторую ячейку. Код цифры opacity 0→1, y 14→0 за .18с cubic-bezier(.23,1,.32,1). Computed styles по кадрам: на 20мс opacity 0/y14px, 70мс .888/2.91px, 120мс .989/.36px, 220мс 1/0. Время от начала наблюдения; reduced motion не проверен.

## components/heroui-input-otp

- Каталог: https://21st.dev/@hero_ui/components/heroui-input-otp
- Назначение: Ввод кода подтверждения
- Вывод: Зрительно разделённые ячейки могут использовать одно поле ввода.
- Основание и ограничения: Демо https://cdn.21st.dev/hero_ui/heroui-input-otp/default/bundle.1784044629378.html: ввод 1234 показал четыре цифры. Анимация движения не измерена; textbox без доступного имени в snapshot. Кандидат.

## components/interfaces-input-otp

- Каталог: https://21st.dev/@jshguo/components/interfaces-input-otp
- Назначение: Ввод кода группами
- Вывод: Разделитель помогает читать длинный код по группам.
- Основание и ограничения: Демо https://cdn.21st.dev/reapollo/interfaces-input-otp/default/bundle.1775122006600.html: ввод 1234 показал цифры с разделителем. Движение не измерено; textbox без доступного имени в snapshot. Кандидат.

## components/otp-input

- Каталог: https://21st.dev/@minhxthanh/components/otp-input
- Назначение: Четырёхзначный код
- Вывод: После цифры переводить фокус дальше и подписывать позиции.
- Основание и ограничения: Демо https://cdn.21st.dev/minhxthanh/otp-input/default/bundle.1785367839846-50aa1414-750d-445b-9730-f9ae5a6632a0.html: ввод первой цифры перевёл фокус на вторую. Код содержит transition 300мс, но движение не измерено; textbox без имён в snapshot. Кандидат.

## components/otp-input

- Каталог: https://21st.dev/@osagi/components/otp-input
- Назначение: Код, отправленный по телефону
- Вывод: Описывать назначение поля и ожидаемую длину кода.
- Основание и ограничения: Демо https://cdn.21st.dev/konsstepnov/otp-input/default/bundle.1792507674370-8f744678-03cb-433f-9de2-2b51800ac718.html: ввод 1234 отобразился в поле. Код содержит анимированный курсор; движение не измерено. Кандидат.

## components/input-otp

- Каталог: https://21st.dev/@preetsuthar17/components/input-otp
- Назначение: Код с разделителем групп
- Вывод: Подпись и разделитель облегчают понимание формата.
- Основание и ограничения: Демо https://cdn.21st.dev/preetsuthar17/input-otp/default/bundle.1758783022615.html: ввод 1234 показал группы. Код содержит вход ячейки scale .8→1 за .2с, но движение не измерено; textbox без доступного имени в snapshot. Кандидат.

