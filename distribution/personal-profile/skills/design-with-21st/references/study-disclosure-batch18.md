# Исследование disclosure-компонентов 21st: партия 18

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла. Неоднозначные состояния отмечены.

## [faq-drawer — @cipriantitire](https://21st.dev/@cipriantitire/components/faq-drawer)

**Назначение:** Карточки вопросов.

**Урок:** Представлять ответы как карточки, которые можно открыть и закрыть.

**Доказательство:** Клик How is a run billed? скрыл ранее видимый ответ. CSS details-content block-size переход 320ms; reduced motion отключает transition. Бандл: https://cdn.21st.dev/cipriantitire/faq-drawer/default/bundle.1792952665765-0b919283-ec29-4d37-84e8-3f1ffb723b77.html

## [slit-type-faq — @kedhareswer](https://21st.dev/@kedhareswer/components/slit-type-faq)

**Назначение:** FAQ о подготовке файлов.

**Урок:** Сочетать поиск и раскрывающиеся вопросы для конкретной задачи.

**Доказательство:** Клик How many ink colours can one print have? показал expanded; точный текст ответа в усечённый снимок не попал. CSS отключает переходы отдельных элементов при reduced motion; обычная длительность раскрытия не установлена. Бандл: https://cdn.21st.dev/kedhareswer/slit-type-faq/default/bundle.1791997936523-812c9bb1-bbc2-4ac2-bc72-a0e89b1433a1.html

## [faq-tabbed-explorer — @uilayout.contact](https://21st.dev/@uilayout.contact/components/faq-tabbed-explorer)

**Назначение:** Навигация по категориям справки.

**Урок:** Сначала выбирать категорию, затем раскрывать вопрос внутри неё.

**Доказательство:** Клик Technical сменил заголовок и список вопросов с general на technical. Код панели ответа задаёт height spring .3s и clip-path spring .4s, bounce 0; это не подтверждает анимацию смены категории. Бандл: https://cdn.21st.dev/uilayout.contact/faq-tabbed-explorer/default/bundle.1787115995852-b3baeb37-25cd-48e6-8009-4e932f84e6d6.html

## [faq-block — @preetsuthar17](https://21st.dev/@preetsuthar17/components/faq-block)

**Назначение:** Поиск среди вопросов.

**Урок:** Размещать поиск над раскрывающимся списком, когда вопросов много.

**Доказательство:** Клик Where can I find documentation? открыл region. Поиск не проверен. В бандле есть duration-200/300; их связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/preetsuthar17/faq-block/default/bundle.1755586203771.html

## [faq-1 — @vamsiy78](https://21st.dev/@vamsiy78/components/faq-1)

**Назначение:** FAQ о тарифах.

**Урок:** Сохранять на экране остальные вопросы при открытии ответа.

**Доказательство:** Клик Can I change plans later? открыл второй ответ и закрыл первый. CSS accordion-down .2s ease-out; reduced motion отключает анимацию. Бандл: https://cdn.21st.dev/vamsiy78/faq-1/default/bundle.1795609295600-f6180305-8eac-4387-bab6-b3b42fafc023.html

## [accordion-2 — @avanishverma4](https://21st.dev/@avanishverma4/components/accordion-2)

**Назначение:** Список вопросов с переключением темы.

**Урок:** Проверять доступное состояние раскрытия, если текст скрывается только визуально.

**Доказательство:** Клик How does the theme toggle work? выполнен, однако снимок доступной структуры остался без видимой смены expanded; переход не подтверждён. CSS содержит duration-300, но связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/avanishverma4/accordion-2/default/bundle.1759213802040.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
