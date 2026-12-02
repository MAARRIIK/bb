# Формы: четырнадцатая партия

Проверка 2 декабря 2026: шесть действий в демо. У первых двух найдён код перехода, остальные четыре кандидаты. Плавность глазами и reduced motion не проверены.

## glass-date-picker

- Каталог: https://21st.dev/@deepraj21/components/glass-date-picker
- Назначение: Календарь в стеклянной панели
- Вывод: Направление движения заголовка может показывать переход между месяцами.
- Основание и ограничения: Демо https://cdn.21st.dev/deepraj21/glass-date-picker/default/bundle.1792636188914-a32b4881-efde-4177-9ed8-d06ca829055c.html: открыт календарь и Next month сменил December 2026 на January 2027. Код заголовка: motion-safe slide-in 320мс cubic-bezier(.22,1,.36,1), смещение направления 24px. Плавность глазами и reduced motion не проверены.

## date-picker-compact

- Каталог: https://21st.dev/@emiralbayrak038/components/date-picker-compact
- Назначение: Выбор диапазона быстрыми вариантами
- Вывод: Подпись диапазона и число дней подтверждают результат быстрого выбора.
- Основание и ограничения: Демо https://cdn.21st.dev/emiralbayrak038/date-picker-compact/default/bundle.1795980655831-d3527119-06a8-4a43-9ac9-16384d5273cc.html: This month сменил диапазон на Dec 1–31, 31 days. Код кнопки меняет цвета с transition-colors; длительность явно на элементе не задана. Плавность и reduced motion не проверены.

## date-picker-with-presets

- Каталог: https://21st.dev/@cnippet-dev/components/date-picker-with-presets
- Назначение: Календарь с готовыми датами
- Вывод: Быстрые варианты должны сразу обновлять выбранную дату календаря.
- Основание и ограничения: Демо https://cdn.21st.dev/cnippet.dev/date-picker-with-presets/default/bundle.1787178212836-6bef761f-a2dd-48e8-a4b0-8887296aecc7.html: Tomorrow выбрал 3 декабря вместо 2 декабря. Параметры движения выбора в бандле не установлены; кандидат.

## natural-language-date-picker

- Каталог: https://21st.dev/@dhxwhy/components/natural-language-date-picker
- Назначение: Ввод даты естественным языком
- Вывод: Рядом со свободным вводом предлагать понятные быстрые варианты и результат распознавания.
- Основание и ограничения: Демо https://cdn.21st.dev/dhxwhy/natural-language-date-picker/default/bundle.1794138758630-674f742d-43d3-40bd-bf29-9a9268801cb3.html: Tomorrow заполнил поле и изменил статус. Демо использует фиксированную дату ноября, расходящуюся с текущей датой; анимация данного действия не установлена. Кандидат.

## heroui-date-picker

- Каталог: https://21st.dev/@hero_ui/components/heroui-date-picker
- Назначение: Сегментированный ввод даты с календарём
- Вывод: Календарь должен быть доступен через именованную кнопку и диалог.
- Основание и ограничения: Демо https://cdn.21st.dev/reapollo/heroui-date-picker/default/bundle.1780348199534.html: Calendar открыл диалог с сеткой June 2026. Параметры анимации открытия не установлены; кандидат.

## heroui-date-range-picker

- Каталог: https://21st.dev/@hero_ui/components/heroui-date-range-picker
- Назначение: Ввод диапазона дат с календарём
- Вывод: Два конца диапазона и календарь должны оставаться доступными с клавиатуры.
- Основание и ограничения: Демо https://cdn.21st.dev/reapollo/heroui-date-range-picker/default/bundle.1780351512219.html: Calendar открыл диалог Trip dates. Параметры анимации открытия не установлены; кандидат.

