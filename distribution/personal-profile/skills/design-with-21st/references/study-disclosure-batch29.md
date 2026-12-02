# Исследование disclosure-компонентов 21st: партия 29

Проверено 2 декабря 2026 года: шесть новых примеров. После клика отслеживались активные анимации и computed height/opacity примерно каждые 40 мс.

## [cue-collapsing-cards-accordion — @aloksivastava1025](https://21st.dev/@aloksivastava1025/components/cue-collapsing-cards-accordion)

**Назначение:** Карточки проектов.

**Урок:** Позволять выбирать карточку проекта и показывать дополнительное действие.

**Доказательство:** Клик Marrow вызвал изменения opacity одного элемента 0→.469 между 0 и 83ms, но снимок доступной структуры не показывает выбранное состояние; связать движение с конечным выбором не удалось. Код CTA: opacity .35s и transform .5s с задержкой .2s. Бандл: https://cdn.21st.dev/larsen66/cue-collapsing-cards-accordion/default/bundle.1794431219783-b98a76d5-1f3c-4e9d-85e9-5cff6f5a0ee9.html

**Движение подтверждено:** нет.

## [radix-accordion — @skyleen77](https://21st.dev/@skyleen77/components/radix-accordion)

**Назначение:** FAQ о библиотеке анимации.

**Урок:** Раскрывать ответы по отдельным заголовкам.

**Доказательство:** Клик How is it different from other libraries? открыл ответ; height DIV 5.41→19.67px и opacity .064→.218 между 32 и 65ms. Код spring stiffness 150/damping 17. Бандл: https://cdn.21st.dev/bundled/1777.html

**Движение подтверждено:** да.

## [accordion-feature-section — @shadcnblockscom](https://21st.dev/@shadcnblockscom/components/accordion-feature-section)

**Назначение:** Секция возможностей продукта.

**Урок:** Показывать подробности выбранной возможности.

**Доказательство:** Клик Tailwind CSS & TypeScript установил expanded и закрыл предыдущую. Опрос нашёл анимации SVG, но их меняющееся свойство не измерено; движение не подтверждено. Код содержит accordion-down, конкретная длительность не установлена. Бандл: https://cdn.21st.dev/bundled/688.html

**Движение подтверждено:** нет.

## [heroui-accordion — @hero_ui](https://21st.dev/@hero_ui/components/heroui-accordion)

**Назначение:** FAQ об оформлении заказа.

**Урок:** Размещать ответ непосредственно под вопросом.

**Доказательство:** Клик How do I place an order? открыл группу; height DIV 23.55→52.02px и opacity .44→.77 между 33 и 83ms. Бандл содержит duration-300, связь с панелью отдельно не установлена. Бандл: https://cdn.21st.dev/larsen66/heroui-accordion/default/bundle.1780269098372.html

**Движение подтверждено:** да.

## [accordion — @fuma-nama](https://21st.dev/@fuma-nama/components/accordion)

**Назначение:** Раскрываемые разделы документации.

**Урок:** Дополнять вопросы ссылкой на конкретный раздел.

**Доказательство:** Клик What is Fumadocs? открыл region; height DIV 10.41→19.55px между 33 и 67ms. CSS accordion-down .2s ease-out; Copy Link не нажималась. Бандл: https://cdn.21st.dev/bundled/934.html

**Движение подтверждено:** да.

## [accordion — @ekmas](https://21st.dev/@ekmas/components/accordion)

**Назначение:** Базовая справка.

**Урок:** Показывать краткий ответ по явному действию.

**Доказательство:** Клик Is it accessible? открыл region; height DIV 13.52→25.39px между 33 и 67ms. CSS accordion-down .2s ease-out; заявление демо о доступности отдельно не проверено. Бандл: https://cdn.21st.dev/bundled/716.html

**Движение подтверждено:** да.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Отсутствие наблюдаемой анимации не доказывает её отсутствия. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
