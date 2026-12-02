# Формы: восьмая партия

Проверка 2 декабря 2026: шесть новых ползунков; у первого проверены изменение и код анимации. Остальные кандидаты: у одного проверено изменение без параметров анимации, у четырёх переход не подтверждён. Плавность и reduced motion не проверялись.

## slider-number-flow

- Каталог: https://21st.dev/@barvian/components/slider-number-flow
- Назначение: Ползунок с анимированным числом
- Вывод: Анимация цифр может показывать изменение величины, если значение остаётся доступным и читаемым.
- Основание и ограничения: Демо https://cdn.21st.dev/bundled/1294.html: Volume 50→51 по ArrowRight, после 700мс snapshot показывает 51. Код NumberFlow: opacity 250мс ease-out, transform 500мс с заданной linear-кривой. Плавность глазами и reduced motion не проверены.

## dual-range-slider

- Каталог: https://21st.dev/@arihantcodes_1f7b8c4d/components/dual-range-slider
- Назначение: Выбор нижней и верхней границ
- Вывод: Обозначить оба ползунка именами Minimum и Maximum и обеспечить управление стрелками.
- Основание и ограничения: Демо https://cdn.21st.dev/bundled/925.html: Minimum 0→1 по ArrowRight, Maximum остался 100. Код бандла просмотрен; параметры движения ползунка не установлены. Кандидат, не засчитывать анимацию.

## slider-marks

- Каталог: https://21st.dev/@ai2/components/slider-marks
- Назначение: Ползунок с делениями
- Вывод: При перетаскивании можно слегка увеличивать маркер, но значение должно быть доступно клавиатуре.
- Основание и ограничения: Демо https://cdn.21st.dev/ai2/slider-marks/default/bundle.1790052626247-9edaa5f7-85c8-4220-9041-35b51142e861.html: slider Value отображён, клик и ArrowRight не подтвердили изменение snapshot. Код: drag scale 1.18, spring stiffness 500 damping 30 mass .6; reduced motion duration 0. Кандидат до подтверждения drag в runtime.

## slider-minimal

- Каталог: https://21st.dev/@ai2/components/slider-minimal
- Назначение: Минималистичные ползунки
- Вывод: Масштаб маркера во время захвата может сообщать о перетаскивании.
- Основание и ограничения: Демо https://cdn.21st.dev/ai2/slider-minimal/default/bundle.1790050233506-7c22d5f8-437a-451d-a9b1-b11722854503.html: показаны пять slider Value, клик не подтвердил изменение значения. Код: drag scale 1.25, spring stiffness 500 damping 30 mass .6; reduced motion duration 0. Кандидат до подтверждения drag в runtime.

## angle-slider

- Каталог: https://21st.dev/@anubra266/components/angle-slider
- Назначение: Выбор угла вращения
- Вывод: Угловому управлению нужны числовое значение и доступное имя.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/angle-slider/default/bundle.1756476749742.html: slider и 180° отображены; ArrowRight не изменил snapshot. Доступное имя slider не видно. Бандл прочитан, параметры анимации не установлены; кандидат.

## basic-slider

- Каталог: https://21st.dev/@anubra266/components/basic-slider
- Назначение: Базовый выбор значения
- Вывод: Проверить работоспособность и подпись ползунка до использования.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/basic-slider/default/bundle.1756190713047.html вернуло пустой snapshot. Код бандла содержит ползунок с focus ring, но состояние и анимация не проверены; кандидат.

