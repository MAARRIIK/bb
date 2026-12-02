# Исследование disclosure-компонентов 21st: партия 19

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла. Движение вживую не подтверждено; verified_motion=false.

## [faq-3 — @educalvolpz](https://21st.dev/@educalvolpz/components/faq-3)

**Назначение:** FAQ с поиском.

**Урок:** Облегчать поиск ответа в длинном списке.

**Доказательство:** Клик How do I get started with SmoothUI? открыл ответ; поиск не проверен. Код анимирует height/opacity; при reduced motion exit duration 0. Обычная длительность не установлена. Бандл: https://cdn.21st.dev/educalvolpz/faq-3/default/bundle.1787108843574-1caaed19-fa76-45a1-a7c3-41f43ea119b1.html

## [faq-4 — @educalvolpz](https://21st.dev/@educalvolpz/components/faq-4)

**Назначение:** FAQ с тематическими табами.

**Урок:** Группировать вопросы по темам и раскрывать выбранный ответ.

**Доказательство:** Клик How do I set up SmoothUI in my project? открыл ответ; переключение табов не проверено. Код анимирует height/opacity; при reduced motion exit duration 0. Обычная длительность не установлена. Бандл: https://cdn.21st.dev/educalvolpz/faq-4/default/bundle.1787110436005-054bf733-f715-41ef-88ab-3ff7138281ec.html

## [shadcn-studio-faq-component-21 — @clevision](https://21st.dev/@clevision/components/shadcn-studio-faq-component-21)

**Назначение:** Раскрывающиеся услуги.

**Урок:** Использовать аккордеон для подробностей услуги, если заголовков недостаточно.

**Доказательство:** Клик Design Engineering установил expanded. Код отдельного Reveal использует opacity/blur/y и duration .5s; его связь с раскрытием конкретного ответа не установлена. Бандл: https://cdn.21st.dev/clevision/shadcn-studio-faq-component-21/default/bundle.1794907698172-bc43d627-b3f4-49c7-908b-6fa5b954ce22.html

## [faq-1 — @hexui-sh](https://21st.dev/@hexui-sh/components/faq-1)

**Назначение:** Вопросы об аккаунте.

**Урок:** Раскрывать ответ непосредственно под вопросом.

**Доказательство:** Клик How do I create an account? открыл region. CSS содержит duration-200, но связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/hexui-sh/faq-1/default/bundle.1790365508739-d1f340af-ccf5-413b-885e-a07e762b09dc.html

## [faq-2 — @hexui-sh](https://21st.dev/@hexui-sh/components/faq-2)

**Назначение:** FAQ по категориям.

**Урок:** Отделять вопросы об аккаунте и совместной работе общим заголовком группы.

**Доказательство:** Клик How do I create an account? открыл region. CSS содержит duration-200, но связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/hexui-sh/faq-2/default/bundle.1790365666373-0a1477d3-15cb-41f2-8988-206aa1428585.html

## [faq — @kevingirelli](https://21st.dev/@kevingirelli/components/faq)

**Назначение:** FAQ с контактным путём.

**Урок:** Добавлять путь к помощи рядом с готовыми ответами.

**Доказательство:** Клик Is there a free trial? открыл region. CSS содержит duration-200, но связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/kevingirelli/faq/default/bundle.1791040341987-a72f438f-a6bf-4fe7-afa3-9635f0f49722.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
