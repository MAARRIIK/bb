# Исследование disclosure-компонентов 21st: партия 22

Проверено 2 декабря 2026 года: шесть новых примеров. После наведения отслеживались активные анимации и computed opacity/transform примерно каждые 40 мс; конечное состояние подтверждено снимком.

## [v-tooltip-7 — @cnippet-dev](https://21st.dev/@cnippet-dev/components/v-tooltip-7)

**Назначение:** Панель форматирования.

**Урок:** Показывать название и горячую клавишу действия рядом с кнопкой.

**Доказательство:** Наведение Bold показало Bold и ⌘ B. В опросе Web Animations изменение opacity/transform не установлено. CSS содержит enter/exit с длительностью по умолчанию .15s. Бандл: https://cdn.21st.dev/cnippet.dev/v-tooltip-7/default/bundle.1785489890247-bdc398ed-aef7-4d0e-a8fb-ca2cbe810455.html

**Движение подтверждено:** нет.

## [v-tooltip-11 — @cnippet-dev](https://21st.dev/@cnippet-dev/components/v-tooltip-11)

**Назначение:** Подпись копирования.

**Урок:** Уточнять назначение кнопки копирования рядом с техническим полем.

**Доказательство:** Наведение Copy API Key показало Copy to clipboard; сама кнопка не нажималась. Опрос нашёл анимации DIV, но opacity и transform не изменялись, движение подсказки не подтверждено. CSS содержит enter/exit по умолчанию .15s. Бандл: https://cdn.21st.dev/cnippet.dev/v-tooltip-11/default/bundle.1785464710034-194dc42d-b163-4046-b784-80c382e2a053.html

**Движение подтверждено:** нет.

## [v-tooltip-12 — @cnippet-dev](https://21st.dev/@cnippet-dev/components/v-tooltip-12)

**Назначение:** Подсказки панели инструментов.

**Урок:** Подписывать иконки панели по наведению.

**Доказательство:** Наведение Automations показало подпись Automations. Изменение свойства в опросе Web Animations не найдено; CSS содержит enter/exit по умолчанию .15s. Бандл: https://cdn.21st.dev/cnippet.dev/v-tooltip-12/default/bundle.1785464551345-b5f9d3c5-6975-405b-b6ba-ee72367bcff4.html

**Движение подтверждено:** нет.

## [v-tooltip-13 — @cnippet-dev](https://21st.dev/@cnippet-dev/components/v-tooltip-13)

**Назначение:** Требования к полю.

**Урок:** Размещать правила ввода рядом с соответствующим полем.

**Доказательство:** Наведение Username format requirements показало правило 3–20 символов. Анимации DIV имели неизменные opacity/transform, движение не подтверждено; CSS содержит enter/exit по умолчанию .15s. Бандл: https://cdn.21st.dev/cnippet.dev/v-tooltip-13/default/bundle.1786675879940-21ce640b-6906-4258-aa3c-73c08b67f859.html

**Движение подтверждено:** нет.

## [animated-tooltip — @lucasbassetti](https://21st.dev/@lucasbassetti/components/animated-tooltip)

**Назначение:** Подсказка участника.

**Урок:** Раскрывать имя и роль при наведении на аватар.

**Доказательство:** Наведение AL показало tooltip Ada Lovelace Design Engineer; измеренная opacity выросла .42→.95 между 44 и 194ms, scale приблизительно .91→.99. Код spring stiffness 170/damping 12/mass .1. Бандл: https://cdn.21st.dev/lucasbassetti/animated-tooltip/default/bundle.1790348170995-f27b38b1-af3c-4590-b147-56633656369a.html

**Движение подтверждено:** да.

## [tooltip — @dixant](https://21st.dev/@dixant/components/tooltip)

**Назначение:** Подсказка с выбором стороны.

**Урок:** Учитывать доступное место вокруг триггера при выборе стороны.

**Доказательство:** Наведение top показало tooltip Position: top; измеренная opacity .11→.92 между 17 и 100ms. CSS tooltip-in .15s ease. Бандл: https://cdn.21st.dev/dixant/tooltip/default/bundle.1794543875342-b91ce7cb-4ce2-4940-b54c-1dc37f3468cb.html

**Движение подтверждено:** да.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Отсутствие наблюдаемой анимации не доказывает её отсутствия. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
