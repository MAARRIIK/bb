# Исследование disclosure-компонентов 21st: партия 7

Проверено 2 декабря 2026 года: шесть новых примеров, клик или наведение с ожиданием 500–700 мс и просмотр опубликованного бандла.

## [c-tooltip-2 — @sean0205](https://21st.dev/@sean0205/components/c-tooltip-2)

**Назначение:** Подсказки вокруг кнопки.

**Урок:** Предлагать расположения подсказки с учётом места и направления интерфейса.

**Доказательство:** Наведение Top открыло Add to library. CSS бандла для cn-tooltip-content задаёт enter с длительностью по умолчанию .15s; визуальная оценка движения не проводилась. Бандл: https://cdn.21st.dev/sean0205/c-tooltip-2/default/bundle.1790132845057-cf2c7d5d-95ab-4c24-b1bb-b18374f6cd50.html

## [stepper — @sudharshanpanidev](https://21st.dev/@sudharshanpanidev/components/stepper)

**Назначение:** Прогресс оформления заказа.

**Урок:** Объявлять номер, статус и назначение каждого этапа; возврат разрешать к завершённому.

**Доказательство:** После Continue и ожидания 500 мс Items стал Completed, Shipping — Current step. Бандл просмотрен; точные параметры движения перехода не установлены. Бандл: https://cdn.21st.dev/sudharshanpanidev/stepper/default/bundle.1792641846434-ce10224b-a992-4389-b18a-54d2adf08de7.html

## [tanstack-charts-tooltip-label-formatter — @paceui](https://21st.dev/@paceui/components/tanstack-charts-tooltip-label-formatter)

**Назначение:** Формат даты в подсказке.

**Урок:** Преобразовывать дату в читаемый формат непосредственно в подсказке.

**Доказательство:** Наведение показало Jul 17, 2024 и значения Running 520, Swimming 310. Код графика задаёт spring 170/18/1; параметры самой подсказки не установлены. Бандл: https://cdn.21st.dev/paceui/tanstack-charts-tooltip-label-formatter/default/bundle.1795748899682-c63f9f62-551c-42e4-b09f-23634d4e4b85.html

## [tanstack-charts-tooltip-label-none — @paceui](https://21st.dev/@paceui/components/tanstack-charts-tooltip-label-none)

**Назначение:** Компактная подсказка без заголовка.

**Урок:** Убирать заголовок только когда контекст оси достаточно понятен без него.

**Доказательство:** Наведение открыло status Running 520, Swimming 310 без заголовка. Код графика задаёт spring 170/18/1; параметры самой подсказки не установлены. Бандл: https://cdn.21st.dev/paceui/tanstack-charts-tooltip-label-none/default/bundle.1795638845252-c7782d32-9869-4899-9471-053feedda69d.html

## [tree-node-tooltip — @ruixen.ui](https://21st.dev/@ruixen.ui/components/tree-node-tooltip)

**Назначение:** Дерево файлов с подсказкой.

**Урок:** Раскрывать ветку отдельно от подсказки узла и сохранять подписи кнопок.

**Доказательство:** Клик src раскрыл components и lib; наведение на components показало tooltip components. Бандл: высота и opacity ветки анимируются .2s; CSS tooltip enter по умолчанию .15s. Бандл: https://cdn.21st.dev/ruixen.ui/tree-node-tooltip/default/bundle.1757726448009.html

## [tooltip-button — @ruixen.ui](https://21st.dev/@ruixen.ui/components/tooltip-button)

**Назначение:** Информационная подсказка у кнопки.

**Урок:** Привязывать краткое пояснение к действию, оставляя его доступным по наведению.

**Доказательство:** Наведение Info показало tooltip More information about this action. CSS бандла задаёт enter по умолчанию .15s с fade-in и zoom-in-95; клавиатурное открытие не проверено. Бандл: https://cdn.21st.dev/ruixen.ui/tooltip-button/default/bundle.1758561791346.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
