# Исследование disclosure-компонентов 21st: партия 21

Проверено 2 декабря 2026 года: шесть новых примеров. После клика измерялись активные анимации и computed height примерно каждые 40 мс; конечное состояние подтверждено снимком.

## [v-accordion-4](https://21st.dev/@cnippet-dev/components/v-accordion-4)

**Назначение:** Объяснение библиотеки.

**Урок:** Кратко раскрывать ответ непосредственно под вопросом.

**Доказательство:** Клик What is Base UI? открыл region; высота DIV 0px на 0ms → 55.06px на 167ms. Код панели: transition height .2s ease-in-out. Бандл: https://cdn.21st.dev/cnippet.dev/v-accordion-4/default/bundle.1787121523011-3e2fc014-1dd8-4f70-b930-1ed3e8fc4bf7.html

**Движение подтверждено:** да.

## [v-accordion-5](https://21st.dev/@cnippet-dev/components/v-accordion-5)

**Назначение:** Возможности API.

**Урок:** Сохранять один выбранный раздел возможностей открытым.

**Доказательство:** Клик API Integration открыл его и закрыл Data Security; открывающийся DIV 0px на 0ms → 36.17px на 83ms. Код панели: transition height .2s ease-in-out. Бандл: https://cdn.21st.dev/cnippet.dev/v-accordion-5/default/bundle.1787122259077-9fe6fe9a-49df-4f0a-8bd0-0b3b2d8e53e9.html

**Движение подтверждено:** да.

## [v-accordion-6](https://21st.dev/@cnippet-dev/components/v-accordion-6)

**Назначение:** FAQ о данных.

**Урок:** Группировать вопросы о счёте и безопасности в компактном списке.

**Доказательство:** Клик Is my data secure? открыл второй ответ и закрыл первый; высота открывающегося DIV 1.66px на 17ms → 74.45px на 100ms. Код панели: transition height .2s ease-in-out. Бандл: https://cdn.21st.dev/cnippet.dev/v-accordion-6/default/bundle.1787123454012-bb9c046d-74c3-4fe3-b2eb-7cd6ed8a4c9e.html

**Движение подтверждено:** да.

## [v-accordion-8](https://21st.dev/@cnippet-dev/components/v-accordion-8)

**Назначение:** Детали продукта.

**Урок:** Раскрывать характеристики продукта по требованию.

**Доказательство:** Клик Product Overview открыл region; высота открывающегося DIV .97px на 17ms → 43.45px на 100ms. Код панели: transition height .2s ease-in-out. Бандл: https://cdn.21st.dev/cnippet.dev/v-accordion-8/default/bundle.1787109084696-4656cd6e-aa01-48e4-8241-977c3447a348.html

**Движение подтверждено:** да.

## [v-accordion-9](https://21st.dev/@cnippet-dev/components/v-accordion-9)

**Назначение:** Права пользователей.

**Урок:** Показывать имя и роль в заголовке, а полномочия — в раскрытии.

**Доказательство:** Клик Sarah Chen открыл region, при этом Alex остался открыт; высота DIV 3.39px на 33ms → 40px на 200ms. Код панели: transition height .2s ease-in-out. Бандл: https://cdn.21st.dev/cnippet.dev/v-accordion-9/default/bundle.1787110862140-55e40d09-9ced-4829-b5ef-cadec97887c8.html

**Движение подтверждено:** да.

## [v-accordion-10](https://21st.dev/@cnippet-dev/components/v-accordion-10)

**Назначение:** История релизов.

**Урок:** Группировать изменения по версии и дате с возможностью сравнить несколько выпусков.

**Доказательство:** Клик v3.1.2 открыл region, v3.2.0 остался открыт; высота DIV 0px на 0ms → 116.53px на 183ms. Код панели: transition height .2s ease-in-out. Бандл: https://cdn.21st.dev/cnippet.dev/v-accordion-10/default/bundle.1787125783792-5251df7b-c2fe-4d38-a8e0-2cc459352fb0.html

**Движение подтверждено:** да.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
