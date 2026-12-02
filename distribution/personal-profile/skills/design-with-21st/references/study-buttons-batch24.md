# Buttons: двадцать четвёртая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## split-button

- Страница: https://21st.dev/@pmalay694/components/split-button
- Задача: Основное действие и меню
- Вывод: Отдельная кнопка раскрытия позволяет сохранить быстрый доступ к основному действию.
- Проверка: Live: More options получил expanded, открылось menu Choose action с выбранным вариантом. Код: пункты проявляются за 200 мс со stagger. Промежуточное движение не измерено; merge не выполнялся. Бандл: https://cdn.21st.dev/pmalay694/split-button/default/bundle.1794991469053-b809129b-4527-4a09-965e-c144df889107.html
- Движение подтверждено: нет

## buildwithme-magnetic-button

- Страница: https://21st.dev/@purnavu-12/components/buildwithme-magnetic-button
- Задача: Магнитная кнопка
- Вывод: Отклик на положение указателя может выделять главный призыв.
- Проверка: Live: hover сместил кнопку примерно на 5,76 px по X. Код: spring stiffness 220 damping 14, CSS transform 320 мс. Бандл: https://cdn.21st.dev/larsen66/buildwithme-magnetic-button/default/bundle.1792017114523-23a58908-b822-48c2-a5f1-d0bd464d2a1d.html
- Движение подтверждено: да

## balloon-button

- Страница: https://21st.dev/@pmalay694/components/balloon-button
- Задача: Кнопка с объёмным эффектом
- Вывод: Декоративная форма должна сохранять доступное название действия.
- Проверка: Live: проверены hover и click Balloon Button; измеримого изменения выбранных узлов не выявлено. Код содержит графический эффект; визуальные кадры не просмотрены. Бандл: https://cdn.21st.dev/pmalay694/balloon-button/default/bundle.1793991732087-a40cc068-b167-45f1-890e-5242cc271233.html
- Движение подтверждено: нет

## copy-button

- Страница: https://21st.dev/@pmalay694/components/copy-button
- Задача: Копирование
- Вывод: Подтверждать копирование рядом с исходной кнопкой.
- Проверка: Live: Copy→Copied. Код: прорисовка значка 300 мс с задержкой 120 мс; промежуточное движение и содержимое буфера не проверены. Бандл: https://cdn.21st.dev/pmalay694/copy-button/default/bundle.1794989918058-34dd70f3-1681-4a5c-bae3-57114ccc0129.html
- Движение подтверждено: нет

## text-fall-button

- Страница: https://21st.dev/@paceui/components/text-fall-button
- Задача: Анимированный текст кнопки
- Вывод: Отдельные буквы могут оживлять акцент, но название должно оставаться читаемым.
- Проверка: Live: при hover несколько букв изменили transform по Y. Код использует анимацию отдельных символов; точная длительность не определена. Снимок показывает повторённое имя кнопки. Бандл: https://cdn.21st.dev/paceui/text-fall-button/default/bundle.1788840886178-4a18ac46-daeb-4f1b-ab4b-4b511cfaf496.html
- Движение подтверждено: да

## motion-fillable-button

- Страница: https://21st.dev/@paceui/components/motion-fillable-button
- Задача: Кнопка с заливкой
- Вывод: Заливка от указателя может сопровождать наведение.
- Проверка: Live: слой вырос из scale 0 до примерно 1 и получил смещение 59,5/17,5 px. Код: положение за указателем анимируется 400 мс easeOut. Бандл: https://cdn.21st.dev/paceui/motion-fillable-button/default/bundle.1795792626810-55b38cb4-be07-4788-95d8-0d60453a9e5f.html
- Движение подтверждено: да
