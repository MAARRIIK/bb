# Исследование disclosure-компонентов 21st: партия 8

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла.

## [spine-accordion — @crafterui](https://21st.dev/@crafterui/components/spine-accordion)

**Назначение:** Галерея с раскрываемыми карточками.

**Урок:** Предоставлять явное состояние выбранной карточки при переходе между проектами.

**Доказательство:** Клик Northern Lights переключил expanded с Coastal Drift на Northern Lights. В бандле flex-basis и opacity переходят за .7s; motion-reduce отключает переход opacity. Бандл: https://cdn.21st.dev/crafterui/spine-accordion/default/bundle.1790281061557-aedf5474-0b39-4bbd-9240-68bead765d88.html

## [glass-accordion — @deepraj21](https://21st.dev/@deepraj21/components/glass-accordion)

**Назначение:** Карточки FAQ со стеклянной поверхностью.

**Урок:** Открывать только выбранный ответ и сохранять подпись у области содержимого.

**Доказательство:** Клик Can I use separated cards? закрыл первый и раскрыл второй ответ. Код задаёт анимацию высоты открытия .38s cubic-bezier(.32,.72,0,1). Бандл: https://cdn.21st.dev/deepraj21/glass-accordion/default/bundle.1792636391557-a4ad558e-d323-4914-b2fe-6ff357a52b53.html

## [single-open-accordion — @ibrandify](https://21st.dev/@ibrandify/components/single-open-accordion)

**Назначение:** FAQ с категориями вопросов.

**Урок:** Дополнять раскрытый ответ короткой категорией для ориентации.

**Доказательство:** Клик When will I be charged? сменил expanded со второго вопроса на первый. Закрытые region остались в снимке, поэтому скрытие от вспомогательных технологий требует отдельной проверки. Код: grid-template-rows .2s ease-out, иконка поворачивается на 45° за .2s. Бандл: https://cdn.21st.dev/ibrandify/single-open-accordion/default/bundle.1791675676853-7494fcd9-b5bf-4371-a97c-fa2fd939df83.html

## [px-accordion — @lumesec](https://21st.dev/@lumesec/components/px-accordion)

**Назначение:** Компактный аккордеон настроек.

**Урок:** Для длинных ответов оставлять прямую связь кнопки и области и отключать взаимодействие с закрытой областью.

**Доказательство:** Клик How is usage counted? переключил expanded с первого вопроса на второй; закрытые тексты также присутствуют в снимке. Код задаёт inert закрытому region и grid-template-rows .35s cubic-bezier(.2,.8,.2,1), отключая transition при reduced motion. Бандл: https://cdn.21st.dev/lumesec/px-accordion/default/bundle.1794150854893-53e691ed-c6f7-4ceb-9335-46803b44df37.html

## [accordion-01 — @felipemenezes098](https://21st.dev/@felipemenezes098/components/accordion-01)

**Назначение:** FAQ с единственным открытым ответом.

**Урок:** Сохранять единый раскрытый пункт для быстрого просмотра коротких ответов.

**Доказательство:** Клик Is it styled? открыл его region и закрыл Is it accessible?. В CSS accordion-down/up определены как .2s ease-out. Бандл: https://cdn.21st.dev/felipemenezes098/accordion-01/default/bundle.1787108059645-23c61714-e830-4880-b77c-a5727826aa53.html

## [accordion-07 — @felipemenezes098](https://21st.dev/@felipemenezes098/components/accordion-07)

**Назначение:** Раскрывающиеся этапы документации.

**Урок:** Для описания настройки и развёртывания сочетать иконку, название и краткий ответ.

**Доказательство:** Клик Configuration открыл соответствующий region и закрыл Getting started. В CSS accordion-down/up определены как .2s ease-out. Бандл: https://cdn.21st.dev/felipemenezes098/accordion-07/default/bundle.1787116840781-a3a7ec7a-c79d-4722-b674-6aca085958ce.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
