# Исследование disclosure-компонентов 21st: партия 28

Проверено 2 декабря 2026 года: шесть новых примеров. После клика отслеживались активные анимации и computed height/opacity примерно каждые 40 мс.

## [cnippet-accordion — @cnippet-dev](https://21st.dev/@cnippet-dev/components/cnippet-accordion)

**Назначение:** Базовые вопросы о библиотеке.

**Урок:** Использовать заголовок-кнопку и отдельный region ответа.

**Доказательство:** Клик What is Base UI? открыл region; высота DIV .97→43.42px между 17 и 100ms. CSS содержит duration-200, связь с панелью отдельно не установлена. Бандл: https://cdn.21st.dev/larsen66/cnippet-accordion/default/bundle.1783974792885.html

**Движение подтверждено:** да.

## [basic-accordion — @educalvolpz](https://21st.dev/@educalvolpz/components/basic-accordion)

**Назначение:** Независимые ответы.

**Урок:** Разрешать одновременно просматривать несколько пояснений.

**Доказательство:** Клик How to use this component? открыл второй ответ, первый остался открыт; height DIV 33.64→163.73px и opacity .19→.64 между 30 и 114ms. Код height spring 500/40 duration .3s, opacity .25s. Бандл: https://cdn.21st.dev/larsen66/basic-accordion/default/bundle.1760168287262.html

**Движение подтверждено:** да.

## [accordion-1 — @anubra266](https://21st.dev/@anubra266/components/accordion-1)

**Назначение:** Разделы творчества.

**Урок:** Выделять выбранное направление и раскрывать описание.

**Доказательство:** Клик Creating Digital Art открыл region и закрыл предыдущий. Опрос нашёл анимации, но измеренные height/opacity не изменялись; движение не подтверждено. CSS содержит duration-200. Бандл: https://cdn.21st.dev/larsen66/accordion-1/default/bundle.1756477598764.html

**Движение подтверждено:** нет.

## [accordion-space — @shadcnspace](https://21st.dev/@shadcnspace/components/accordion-space)

**Назначение:** Разделы рабочего пространства.

**Урок:** Дополнять название раздела кратким описанием до раскрытия.

**Доказательство:** Клик Documents открыл region; height DIV 0→53.5px между 0 и 167ms. Снимок обозначил открытую кнопку disabled, это требует отдельной проверки. CSS accordion-down .2s ease-out. Бандл: https://cdn.21st.dev/lyanchouss/accordion-space/default/bundle.1772631277915.html

**Движение подтверждено:** да.

## [accordion-multi-level — @shadcnspace](https://21st.dev/@shadcnspace/components/accordion-multi-level)

**Назначение:** Вложенные разделы компании.

**Урок:** Открывать вложенные пункты внутри выбранного раздела.

**Доказательство:** Клик Company Overview открыл region с вложенной кнопкой; height DIV 25.55→75.45px между 33 и 117ms. Открытая кнопка в снимке disabled, требуется отдельная проверка. CSS accordion-down .2s ease-out. Бандл: https://cdn.21st.dev/larsen66/accordion-multi-level/default/bundle.1772724010499.html

**Движение подтверждено:** да.

## [unlumen-motion-faqs-accordion — @unlumen](https://21st.dev/@unlumen/components/unlumen-motion-faqs-accordion)

**Назначение:** FAQ с плавным раскрытием.

**Урок:** Показывать ответ под вопросом и сохранять читаемый ритм движения.

**Доказательство:** Клик What is Unlumen UI? открыл region; height DIV 16.34→100.77px, opacity .21→.74 между 27 и 110ms. Код height spring 340/34/.9 и opacity .2s. Бандл: https://cdn.21st.dev/larsen66/unlumen-motion-faqs-accordion/default/bundle.1791981293786-86312490-2b84-4087-95e3-d316772db393.html

**Движение подтверждено:** да.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Отсутствие наблюдаемой анимации не доказывает её отсутствия. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
