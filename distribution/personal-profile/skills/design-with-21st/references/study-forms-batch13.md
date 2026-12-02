# Формы: тринадцатая партия

Проверка 2 декабря 2026: шесть действий в живых демо. У пяти состояния связаны с кодом анимации, шестое — кандидат. Плавность глазами и reduced motion не проверялись.

## aria-css-datepicker

- Каталог: https://21st.dev/@adobe/components/aria-css-datepicker
- Назначение: Ввод даты с календарём
- Вывод: Календарь можно раскрывать коротким смещением и прозрачностью, сохраняя сегменты даты и доступную сетку.
- Основание и ограничения: Демо https://cdn.21st.dev/adobe/aria-css-datepicker/default/bundle.1792498739797-0f5175ad-c452-41a3-a4ae-1a970cb0077e.html: кнопка Календарь открыла dialog с сеткой декабря. CSS popover: opacity и transform .2с; вход/выход opacity 0 с translateY ±8px по стороне. Плавность глазами и reduced motion не проверены.

## date-picker-compact

- Каталог: https://21st.dev/@ai2/components/date-picker-compact
- Назначение: Компактное поле выбора даты
- Вывод: Календарь может появляться лёгким увеличением и смещением при ограниченном пространстве.
- Основание и ограничения: Демо https://cdn.21st.dev/ai2/date-picker-compact/default/bundle.1790047775550-73cb4ed5-6267-4f8f-be52-002d32dc42e7.html: Pick a date раскрыт. Код popup: opacity 0→1, scale .97→1, y −4→0 spring stiffness 380 damping 28; reduced motion .12с. Клавиатура, плавность и reduced motion в runtime не проверены.

## date-picker-preset

- Каталог: https://21st.dev/@ai2/components/date-picker-preset
- Назначение: Выбор даты с быстрыми вариантами
- Вывод: Быстрые варианты сокращают выбор распространённых дат; их полные даты должны быть доступны в имени.
- Основание и ограничения: Демо https://cdn.21st.dev/ai2/date-picker-preset/default/bundle.1790009970990-35b445b9-e075-44a1-a230-81196f5a7aa2.html: открыт список и Tomorrow установил 2026-01-16. Код popup opacity 0→1 scale .96→1 y −6→0; spring stiffness 340 damping 26, reduced motion .12с. Базовая дата демо фиксирована; визуальная плавность и reduced motion не проверены.

## date-picker-tone

- Каталог: https://21st.dev/@ai2/components/date-picker-tone
- Назначение: Поле даты с семантическим состоянием
- Вывод: Семантический цвет поля сочетать с доступной подписью и проверяемым состоянием.
- Основание и ограничения: Демо https://cdn.21st.dev/ai2/date-picker-tone/default/bundle.1790046403971-12a066aa-cd9a-4abf-a0bd-e9bd49557049.html: Info date раскрыт. Код popup opacity 0→1 scale .96→1 y −6→0, spring stiffness 340 damping 26; reduced motion .12с. Плавность и reduced motion в runtime не проверены.

## date-range-picker-card

- Каталог: https://21st.dev/@bidyut10/components/date-range-picker-card
- Назначение: Выбор диапазона дат
- Вывод: После выбора начала явно предложить выбрать конец диапазона.
- Основание и ограничения: Демо https://cdn.21st.dev/bidyut10/date-range-picker-card/default/bundle.1790815948066-4da01cfe-4dc6-431c-9895-7d8812e2ee40.html: нажатие 15 изменило подпись на Dec 15 – pick end. Код подписи: starting opacity 0→1, transition 300мс ease-out; кнопка даты transition-all 200мс. Плавность и reduced motion не проверены.

## datetime-picker

- Каталог: https://21st.dev/@BelkacemYerfa/components/datetime-picker
- Назначение: Сегментированный ввод даты и времени
- Вывод: Управление стрелками должно корректно переносить месяц и год.
- Основание и ограничения: Демо https://cdn.21st.dev/bundled/1298.html: ArrowUp в месяце перевёл 12/2026 в 01/2027. Код просмотрен, параметры анимации именно этого изменения не установлены; кандидат.

