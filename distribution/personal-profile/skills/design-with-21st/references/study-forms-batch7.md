# Формы: седьмая партия

Проверка 2 декабря 2026: шесть действий в демо и код переходов; у последнего состояние не подтверждено snapshot и он остаётся кандидатом. Визуальная плавность и reduced motion не проверялись.

## radio-group-styled

- Каталог: https://21st.dev/@ai2/components/radio-group-styled
- Назначение: Сегментированный выбор одного варианта
- Вывод: Перемещать общий фон между выбранными вариантами, сохраняя радиосемантику и выбор стрелками.
- Основание и ограничения: Демо https://cdn.21st.dev/ai2/radio-group-styled/default/bundle.1789961241494-b4e47056-530d-4a3e-91d1-70478a1c22f1.html: Option B выбран вместо A. Код: layoutId общего индикатора, spring stiffness 500 damping 34; reduced-motion задаёт duration 0. Промежуточное движение, клавиатура и reduced motion не проверены в runtime.

## radio-group-tone

- Каталог: https://21st.dev/@ai2/components/radio-group-tone
- Назначение: Выбор плана в карточках
- Вывод: Анимировать точку выбора независимо от цвета карточки; подписи и радиосемантика сохраняют значение состояния.
- Основание и ограничения: Демо https://cdn.21st.dev/ai2/radio-group-tone/default/bundle.1790048870772-fff608ab-da4c-437f-aa73-5993b5760b60.html: Team plan выбран вместо Pro. Код: scale точки 0↔1, spring stiffness 500 damping 34, reduced-motion duration 0. Плавность и reduced motion в runtime не проверены.

## sentiment-radio-group

- Каталог: https://21st.dev/@ruixen.ui/components/sentiment-radio-group
- Назначение: Выбор оценки опыта с пояснениями
- Вывод: Описание рядом с каждой оценкой уменьшает неоднозначность значков.
- Основание и ограничения: Демо https://cdn.21st.dev/ruixen.ui/sentiment-radio-group/default/bundle.1758994507385.html: Happy выбран вместо Neutral. Код карточки transition-all и изменение border/background/text при checked; длительность явно на карточке не задана. Плавность и reduced motion не проверены.

## emoji-radio-group

- Каталог: https://21st.dev/@ruixen.ui/components/emoji-radio-group
- Назначение: Компактная оценка эмоции
- Вывод: Дополнять эмодзи текстом и изменять выбранное состояние не одним символом.
- Основание и ограничения: Демо https://cdn.21st.dev/ruixen.ui/emoji-radio-group/default/bundle.1758994206276.html: Neutral выбран вместо Happy. Код: transition-all, hover scale 1.05, при checked меняются граница, фон и текст; явная длительность на элементе не задана. Плавность и reduced motion не проверены.

## 3d-radio-group

- Каталог: https://21st.dev/@ravikatiyar162/components/3d-radio-group
- Назначение: Радиокнопки с объёмным индикатором
- Вывод: Продолжительное упругое движение индикатора подходит выразительным демонстрациям; проверить уместность в частых действиях.
- Основание и ограничения: Демо https://cdn.21st.dev/ravikatiyar162/3d-radio-group/default/bundle.1755159401940.html: выбран вариант 2 вместо 1. Код: transform шара 800мс cubic-bezier(1,-.4,0,1.4), checked translateX(0). Плавность и reduced motion не проверены.

## glass-radio-group

- Каталог: https://21st.dev/@ravikatiyar162/components/glass-radio-group
- Назначение: Сегментированный выбор из трёх уровней
- Вывод: Перемещающийся фон может показывать единственный выбранный вариант; проверять доступное имя и клавиатуру.
- Основание и ограничения: Демо https://cdn.21st.dev/ravikatiyar162/glass-radio-group/default/bundle.1755245476836.html: клик Gold выполнен, snapshot не показал checked, элементы представлены generic. Код: glider translateX 0/100/200%, transform .5с cubic-bezier(.37,1.95,.66,.56), background и shadow .4с ease-in-out. Runtime-анимация, состояние и reduced motion не подтверждены снимком; кандидат.

