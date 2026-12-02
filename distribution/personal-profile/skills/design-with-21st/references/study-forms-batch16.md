# Формы: шестнадцатая партия

Проверка 2 декабря 2026: шесть действий в демо. У пяти найдены соответствующие переходы, колесо остаётся кандидатом. Плавность глазами и reduced motion не проверены.

## date-picker

- Каталог: https://21st.dev/@serayudigital/components/date-picker
- Назначение: Календарь с навигацией месяцев
- Вывод: Короткое смещение сетки показывает смену месяца; локализованные имена дат помогают ориентироваться.
- Основание и ограничения: Демо https://cdn.21st.dev/serayudigital/date-picker/default/bundle.1792642466761-cda29938-f90b-4ae7-94f2-b18db6552aff.html: Next month сменил Desember 2026 на Januari 2027. Код сетки: translateX с transition 220мс cubic-bezier(.2,0,0,1), отключается флагом reduced motion. Плавность глазами и reduced motion в runtime не проверены.

## date-time-picker

- Каталог: https://21st.dev/@ruixen.ui/components/date-time-picker
- Назначение: Ввод даты и времени
- Вывод: Раскрывать календарь рядом с полями времени, сохраняя чёткие доступные состояния.
- Основание и ограничения: Демо https://cdn.21st.dev/ruixen.ui/date-time-picker/default/bundle.1757753624868.html: Pick a date открыл диалог. Код popover: animate-in/out, fade 0, zoom 95%, slide по стороне; CSS default .15с. Плавность и reduced motion не проверены.

## dropdown-range-date-picker

- Каталог: https://21st.dev/@ruixen.ui/components/dropdown-range-date-picker
- Назначение: Выбор диапазона дат с месяцем и годом
- Вывод: В диалоге диапазона показывать календарь и управление применением.
- Основание и ограничения: Демо https://cdn.21st.dev/ruixen.ui/dropdown-range-date-picker/default/bundle.1758992494209.html: Pick a date range открыл диалог. Код popover: fade, zoom 95%, slide по стороне; CSS default .15с. Плавность и reduced motion не проверены.

## universal-date-picker

- Каталог: https://21st.dev/@ruixen.ui/components/universal-date-picker
- Назначение: Переключение одиночной даты и диапазона
- Вывод: Разные режимы выбора могут использовать один календарный диалог с быстрыми периодами.
- Основание и ограничения: Демо https://cdn.21st.dev/ruixen.ui/universal-date-picker/default/bundle.1758959564165.html: выбран Range и открыт диалог. Код popover: fade, zoom 95%, slide по стороне; CSS default .15с. Плавность и reduced motion не проверены.

## calendar-date-and-time-picker

- Каталог: https://21st.dev/@shadcn/components/calendar-date-and-time-picker
- Назначение: Выбор даты и времени
- Вывод: Кнопка даты должна раскрывать календарь рядом с полем времени.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/calendar-date-and-time-picker/default/bundle.1749974196925.html: Date открыл календарный диалог. Код popover: fade, zoom 95%, slide по стороне; CSS default .15с. Плавность и reduced motion не проверены.

## date-wheel-picker

- Каталог: https://21st.dev/@osiris-balonga/components/date-wheel-picker
- Назначение: Колёсный выбор даты
- Вывод: Колесо должно сообщать выбранное значение в доступном состоянии.
- Основание и ограничения: Демо https://cdn.21st.dev/osiris-balonga/date-wheel-picker/default/bundle.1768783490651.html: ArrowUp в Select day выполнен, snapshot содержит все цифры и не доказывает смену значения. Код просмотрен, параметры движения не установлены; кандидат.

