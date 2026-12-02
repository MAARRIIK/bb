# Формы: двадцатая партия

Проверка 2 декабря 2026: шесть OTP-демо. У первого измерено рисование галочки computed styles по кадрам; остальные кандидаты. Reduced motion не проверен.

## be-ui-otp-input

- Каталог: https://21st.dev/@starc007/components/be-ui-otp-input
- Назначение: Подтверждение одноразового кода
- Вывод: Успех можно дополнить рисующейся галочкой и текстовым подтверждением.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/be-ui-otp-input/default/bundle.1782397481606.html: код 123456 показал Verified. Код pathLength 0→1 за .35с с задержкой .1с. Computed stroke-dasharray по кадрам: 0/1 на 105–189мс наблюдения, .715/1 на 272мс, .946/1 на 356мс и 1/1 на 605мс. Время от начала наблюдения; reduced motion не проверен.

## input-otp

- Каталог: https://21st.dev/@shadcn/components/input-otp
- Назначение: Базовое поле одноразового кода
- Вывод: Проверить доступное имя поля и ввод.
- Основание и ограничения: Демо https://cdn.21st.dev/bundled/904.html: ввод 1234 принят. Код просмотрен, движение не измерено; textbox без имени в snapshot. Кандидат.

## input-otp-10

- Каталог: https://21st.dev/@shadcnspace/components/input-otp-10
- Назначение: OTP с декоративной обратной связью
- Вывод: Анимацию поля сопровождать доступной подписью.
- Основание и ограничения: Демо https://cdn.21st.dev/shadcnspace/input-otp-10/default/bundle.1788833985456-2db31489-4494-4e3a-aca6-c5f7c196043f.html: ввод 1234 принят. Код содержит эффекты, но движение не измерено; textbox без имени в snapshot. Кандидат.

## otp-input

- Каталог: https://21st.dev/@support_596fe4b8/components/otp-input
- Назначение: Варианты подтверждения одноразовым кодом
- Вывод: Отдельно обозначать канал и длину кода.
- Основание и ограничения: Демо https://cdn.21st.dev/support_596fe4b8/otp-input/default/bundle.1794154433461-17b32a27-e819-4adf-a733-317a62484276.html: поле One-time code приняло 1234. Код содержит анимацию автозаполнения, но она не измерена; кандидат.

## 8bit-input-otp

- Каталог: https://21st.dev/@theorcdev/components/8bit-input-otp
- Назначение: Одноразовый код в пиксельном стиле
- Вывод: Сохранять доступное имя при декоративном оформлении.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/8bit-input-otp/default/bundle.1779976415420.html: One-time code принял 1234. Код просмотрен, движение не измерено; кандидат.

## input-otp-alphanumeric

- Каталог: https://21st.dev/@uiable/components/input-otp-alphanumeric
- Назначение: Буквенно-цифровой код
- Вывод: Явно показывать допустимые символы и назначение кода.
- Основание и ограничения: Демо https://cdn.21st.dev/uiable/input-otp-alphanumeric/default/bundle.1790065213059-fa8a605e-9890-43d3-a7a8-8967a4f179a1.html: поле приняло AB12. Код просмотрен, движение не измерено; textbox без имени в snapshot. Кандидат.

