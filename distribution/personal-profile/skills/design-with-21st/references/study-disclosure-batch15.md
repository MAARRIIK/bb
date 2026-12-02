# Исследование disclosure-компонентов 21st: партия 15

Проверено 2 декабря 2026 года: шесть новых примеров, наведение и снимок через 700 мс, а также просмотр опубликованного бандла.

## [tooltip-07 — @felipemenezes098](https://21st.dev/@felipemenezes098/components/tooltip-07)

**Назначение:** Светлая подсказка.

**Урок:** Контраст подсказки можно адаптировать к тёмному окружению.

**Доказательство:** Наведение Hover me показало Light tooltip via dark class. CSS enter по умолчанию .15s. Бандл: https://cdn.21st.dev/felipemenezes098/tooltip-07/default/bundle.1785464750278-c4f80416-d777-4625-8d58-cebb69f824f3.html

## [tooltip-09 — @felipemenezes098](https://21st.dev/@felipemenezes098/components/tooltip-09)

**Назначение:** Подсказка без стрелки.

**Урок:** Для плотной панели можно убрать стрелку, сохраняя связь с триггером близостью.

**Доказательство:** Наведение No arrow показало Clean tooltip without the arrow. CSS enter по умолчанию .15s. Бандл: https://cdn.21st.dev/felipemenezes098/tooltip-09/default/bundle.1785464782240-ebdee8fd-2ce4-4bbd-9e8f-8684f7083bb9.html

## [tooltip — @mayurrawte](https://21st.dev/@mayurrawte/components/tooltip)

**Назначение:** Пояснение разрешения действия.

**Урок:** Уточнять последствия автоматического действия рядом с его названием.

**Доказательство:** Наведение Auto-approve показало tooltip Auto-approve read-only tool calls. CSS задаёт tooltip-in .15s ease-out. Бандл: https://cdn.21st.dev/mayurrawte/tooltip/default/bundle.1794518291838-45b50d9a-91ab-4743-92ce-ac6d063e3b2a.html

## [tooltip — @wensity](https://21st.dev/@wensity/components/tooltip)

**Назначение:** Подсказка помощи.

**Урок:** Давать короткое пояснение у кнопки, включая доступ с клавиатуры при проверке внедрения.

**Доказательство:** Наведение Hover for help показало Keyboard focus and hover both work; фокус вручную не проверен. CSS ending-style .1s, reduced motion отключает transition. Бандл: https://cdn.21st.dev/wensity/tooltip/default/bundle.1790299419892-4568ef9e-f87a-4e83-aa27-bae2af1ada34.html

## [tooltip — @murad-sinatra](https://21st.dev/@murad-sinatra/components/tooltip)

**Назначение:** Подсказка действия архивации.

**Урок:** Уточнять объект действия коротким текстом.

**Доказательство:** Наведение Archive показало tooltip Archive this project. Код перехода использует opacity и transform; reduced motion сокращает duration до .01ms. Обычная длительность переменной не установлена. Бандл: https://cdn.21st.dev/murad-sinatra/tooltip/default/bundle.1792637076312-58d30d70-3ca6-4527-833c-3fc5e07a5175.html

## [tooltip — @sean0205](https://21st.dev/@sean0205/components/tooltip)

**Назначение:** Подсказка дополнительной информации.

**Урок:** Уточнять назначение функции без постоянного текста на панели.

**Доказательство:** Наведение Default tooltip показало tooltip Get detailed information about this feature. CSS enter/exit по умолчанию .15s, с fade-in и zoom-in-95. Бандл: https://cdn.21st.dev/sean0205/tooltip/default/bundle.1752082296386.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
