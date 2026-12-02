# Исследование disclosure-компонентов 21st: партия 23

Проверено 2 декабря 2026 года: шесть новых примеров. После клика отслеживались активные анимации и computed height примерно каждые 40 мс, кроме отдельно отмеченного случая.

## [v-accordion-11 — @cnippet-dev](https://21st.dev/@cnippet-dev/components/v-accordion-11)

**Назначение:** Поиск по FAQ.

**Урок:** Сочетать поиск с раскрытием ответа в списке.

**Доказательство:** Клик How do I reset my password? открыл region; высота DIV .97px на 17ms → 43.42px на 100ms. CSS accordion-down по умолчанию .2s ease-out. Поиск не проверен. Бандл: https://cdn.21st.dev/cnippet.dev/v-accordion-11/default/bundle.1787127077545-7a1b2484-03a9-466d-8cd8-326806c7f551.html

**Движение подтверждено:** да.

## [accordion-1 — @brijr](https://21st.dev/@brijr/components/accordion-1)

**Назначение:** Секция FAQ.

**Урок:** Размещать контактный путь рядом с раскрываемыми ответами.

**Доказательство:** Клик Lorem ipsum dolor sit amet? открыл region; высота DIV 24.97px на 33ms → 73.88px на 117ms. CSS accordion-down .2s ease-out. Бандл: https://cdn.21st.dev/larsen66/accordion-1/default/bundle.1757994402489.html

**Движение подтверждено:** да.

## [accordion-1 — @clevision](https://21st.dev/@clevision/components/accordion-1)

**Назначение:** FAQ о заказе.

**Урок:** Оставлять связанные вопросы видимыми при просмотре ответа.

**Доказательство:** Клик What is your return policy? открыл ответ; высота открывающегося DIV 7.52px на 17ms → 27.36px на 67ms. CSS accordion-down .2s ease-out. Бандл: https://cdn.21st.dev/larsen66/accordion-1/default/bundle.1760374725373.html

**Движение подтверждено:** да.

## [accordion-1 — @SubframeApp](https://21st.dev/@SubframeApp/components/accordion-1)

**Назначение:** Базовая раскрываемая область.

**Урок:** Проверять семантику управляющего элемента при минимальном оформлении.

**Доказательство:** Клик Accordion header показал Accordion contents; триггер в снимке generic cursor pointer. Движение во времени не измерено; конкретные параметры не установлены. Бандл: https://cdn.21st.dev/larsen66/accordion-1/default/bundle.1755900922140.html

**Движение подтверждено:** нет.

## [accordion-1 — @olivier_1b6cd5bc](https://21st.dev/@olivier_1b6cd5bc/components/accordion-1)

**Назначение:** Описание продукта.

**Урок:** Раскрывать подробности продукта по заголовку.

**Доказательство:** Клик Product Information открыл region; высота DIV 39.64px на 33ms → 116.97px на 117ms. Снимок обозначил открытую кнопку disabled, это требует отдельной проверки. CSS accordion-down .2s ease-out. Бандл: https://cdn.21st.dev/larsen66/accordion-1/default/bundle.1755555139285.html

**Движение подтверждено:** да.

## [one-accordion — @edwinvakayil](https://21st.dev/@edwinvakayil/components/one-accordion)

**Назначение:** Сравнение реализаций аккордеона.

**Урок:** Размещать пояснение об использовании под понятным вопросом.

**Доказательство:** Клик How should I use this page? открыл region; высота DIV 19.77px на 33ms → 72.59px на 167ms. CSS accordion-down .2s ease-out. Бандл: https://cdn.21st.dev/lyanchouss/one-accordion/default/bundle.1780078237453.html

**Движение подтверждено:** да.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
