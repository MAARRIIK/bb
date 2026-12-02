# Исследование disclosure-компонентов 21st: партия 10

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла.

## [outline-accordion — @sean0205](https://21st.dev/@sean0205/components/outline-accordion)

**Назначение:** FAQ с контуром.

**Урок:** Сворачивать предыдущий ответ при выборе другого, сохраняя краткий список.

**Доказательство:** Клик Who benefits from ReUI? открыл region. CSS задаёт поворот SVG на 180° и duration 200ms для его линии; параметры высоты не установлены. Бандл: https://cdn.21st.dev/sean0205/outline-accordion/default/bundle.1751352313745.html

## [base-accordion — @sean0205](https://21st.dev/@sean0205/components/base-accordion)

**Назначение:** Базовый FAQ.

**Урок:** Размещать ответ в region, связанной с кнопкой заголовка.

**Доказательство:** Клик What is ReUI? открыл region и установил expanded. CSS содержит поворот SVG на 180° и duration 200ms для линии; параметры высоты не установлены. Бандл: https://cdn.21st.dev/sean0205/base-accordion/default/bundle.1758780821537.html

## [accordion-1 — @sean0205](https://21st.dev/@sean0205/components/accordion-1)

**Назначение:** Раскрывающийся список вопросов.

**Урок:** Для коротких справочных ответов оставлять заголовки видимыми.

**Доказательство:** Клик What is ReUI? открыл region и установил expanded. CSS содержит поворот SVG на 180° и duration 200ms для линии; параметры высоты не установлены. Бандл: https://cdn.21st.dev/sean0205/accordion-1/default/bundle.1751396903318.html

## [icon-accordion — @sidiora-labs](https://21st.dev/@sidiora-labs/components/icon-accordion)

**Назначение:** Список возможностей с иконками.

**Урок:** Связывать иконку и заголовок с коротким раскрываемым описанием.

**Доказательство:** Клик Fast открыл описание, закрыв Themeable. Код: содержимое height/opacity/blur spring stiffness 300 damping 30; геометрия карточки spring 300/24. Бандл: https://cdn.21st.dev/sidiora-labs/icon-accordion/default/bundle.1792636582626-c88a4913-cb12-4e0a-8a46-f7bab898c92c.html

## [accordion-09 — @shadcnspace](https://21st.dev/@shadcnspace/components/accordion-09)

**Назначение:** FAQ с несколькими открытыми ответами.

**Урок:** Разрешать одновременно сравнивать ответы, когда они независимы.

**Доказательство:** Клик Is my data secure? открыл второй ответ, при этом первый остался expanded. В бандле присутствуют duration-200 и duration-700, но связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/shadcnspace/accordion-09/default/bundle.1789798717732-37282743-a70c-486a-8b9d-513d77c08818.html

## [frequently-asked-questions-with-accordion — @scrollxui](https://21st.dev/@scrollxui/components/frequently-asked-questions-with-accordion)

**Назначение:** FAQ со ссылкой поддержки.

**Урок:** Добавлять прямой путь к поддержке рядом с вопросами, когда готового ответа может не быть.

**Доказательство:** Клик What is the purpose of this website? открыл ответ. Код входа списка: .5s с задержкой .5s, элементы .35s с задержкой .5s плюс .07s на индекс; параметры собственно раскрытия не установлены. Бандл: https://cdn.21st.dev/scrollxui/frequently-asked-questions-with-accordion/default/bundle.1790118526161-db8fc8a3-c308-4183-9941-42b97cfc1ed7.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
