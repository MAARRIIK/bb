# Исследование disclosure-компонентов 21st: партия 24

Проверено 2 декабря 2026 года: шесть новых примеров. После наведения отслеживались активные анимации и computed opacity/transform примерно каждые 40 мс.

## [contemt-tooltip — @shadcnspace](https://21st.dev/@shadcnspace/components/contemt-tooltip)

**Назначение:** Развёрнутая подсказка.

**Урок:** Использовать заголовок и пояснение для дополнительного контекста.

**Доказательство:** Наведение Content Tooltip показало Design for Everyone и текст. В опросе анимаций opacity/transform оставались неизменными; движение не подтверждено. CSS enter по умолчанию .15s. В снимке видны вложенные кнопки. Бандл: https://cdn.21st.dev/larsen66/contemt-tooltip/default/bundle.1772653694817.html

**Движение подтверждено:** нет.

## [tooltip-position — @shadcnspace](https://21st.dev/@shadcnspace/components/tooltip-position)

**Назначение:** Размещение подсказки.

**Урок:** Подбирать сторону подсказки по доступному пространству.

**Доказательство:** Наведение Left показало tooltip Left. Опрос не выявил изменения opacity/transform; движение не подтверждено. CSS enter по умолчанию .15s. В снимке видны вложенные кнопки. Бандл: https://cdn.21st.dev/larsen66/tooltip-position/default/bundle.1772650656197.html

**Движение подтверждено:** нет.

## [error-tooltip — @shadcnspace](https://21st.dev/@shadcnspace/components/error-tooltip)

**Назначение:** Сообщение об ошибке.

**Урок:** Уточнять ошибку рядом с элементом управления.

**Доказательство:** Наведение Error Tooltip показало сообщение This is an error tooltip. Опрос не выявил изменения opacity/transform; движение не подтверждено. CSS enter по умолчанию .15s. В снимке видны вложенные кнопки. Бандл: https://cdn.21st.dev/larsen66/error-tooltip/default/bundle.1772647669362.html

**Движение подтверждено:** нет.

## [rounded-tooltip — @shadcnspace](https://21st.dev/@shadcnspace/components/rounded-tooltip)

**Назначение:** Компактная округлая подсказка.

**Урок:** Выбирать форму подсказки согласно стилю интерфейса.

**Доказательство:** Наведение Rounded показало tooltip This tooltip is rounded. Опрос не выявил изменения opacity/transform; движение не подтверждено. CSS enter по умолчанию .15s. В снимке видны вложенные кнопки. Бандл: https://cdn.21st.dev/larsen66/rounded-tooltip/default/bundle.1772651823654.html

**Движение подтверждено:** нет.

## [animated-tooltip — @shadcnspace](https://21st.dev/@shadcnspace/components/animated-tooltip)

**Назначение:** Подсказка участника команды.

**Урок:** Раскрывать имя и роль при наведении на изображение.

**Доказательство:** Наведение Aarav Mehta показало имя и роль AI Researcher. Опрос нашёл анимацию, но измеренные opacity/transform не менялись; движение не подтверждено. Код использует spring stiffness 100/damping 15 для x и rotate. Бандл: https://cdn.21st.dev/larsen66/animated-tooltip/default/bundle.1772709544969.html

**Движение подтверждено:** нет.

## [8bit-tooltip — @theorcdev](https://21st.dev/@theorcdev/components/8bit-tooltip)

**Назначение:** Игровая подсказка награды.

**Урок:** Использовать короткий текст награды у игрового действия.

**Доказательство:** Наведение Hover Me показало tooltip +50 XP; opacity DIV 0→.92 и scale .95→.996 между 0 и 100ms. CSS enter по умолчанию .15s. Бандл: https://cdn.21st.dev/larsen66/8bit-tooltip/default/bundle.1779979678561.html

**Движение подтверждено:** да.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Отсутствие наблюдаемой анимации не доказывает её отсутствия. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
