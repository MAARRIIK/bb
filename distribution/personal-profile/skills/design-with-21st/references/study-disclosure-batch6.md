# Исследование disclosure-компонентов 21st: партия 6

Проверено 2 декабря 2026 года: шесть новых примеров. Каждый открыт в живом демо, выполнено наведение и снято состояние через 500–700 мс; код бандлов просмотрен на движение.

## [tanstack-charts-tooltip-indicator-none — @paceui](https://21st.dev/@paceui/components/tanstack-charts-tooltip-indicator-none)

**Назначение:** Подсказка графика без маркеров.

**Урок:** Компактный список значений подходит, когда ряды уже различимы по названиям.

**Доказательство:** При наведении статус сменился с 16 июля на 17 июля и показал Running 520, Swimming 310. В бандле spring графика stiffness 170/damping 18/mass 1; параметры самой подсказки не установлены. Бандл: https://cdn.21st.dev/paceui/tanstack-charts-tooltip-indicator-none/default/bundle.1795803729592-66f3115e-a96a-4bb5-9d10-fe2ddd34e43f.html

## [tanstack-charts-tooltip-indicator-line — @paceui](https://21st.dev/@paceui/components/tanstack-charts-tooltip-indicator-line)

**Назначение:** Подсказка с линейным маркером рядов.

**Урок:** Маленький линейный маркер рядом с названием помогает связать подпись с графиком.

**Доказательство:** Наведение показало status 17 июля и два ряда с символом ▎. В бандле spring графика stiffness 170/damping 18/mass 1; движение подсказки отдельно не установлено. Бандл: https://cdn.21st.dev/paceui/tanstack-charts-tooltip-indicator-line/default/bundle.1795748796455-d13911f8-7b98-4f5b-bb17-155b3fb7dc1f.html

## [tanstack-charts-tooltip-label-custom — @paceui](https://21st.dev/@paceui/components/tanstack-charts-tooltip-label-custom)

**Назначение:** Подсказка с пользовательским заголовком.

**Урок:** Давать группе значений осмысленный заголовок, если дата вторична для задачи.

**Доказательство:** Наведение открыло status Activities с Running 520 и Swimming 310. Бандл задаёт spring графика 170/18/1; параметры анимации самой подсказки отдельно не установлены. Бандл: https://cdn.21st.dev/paceui/tanstack-charts-tooltip-label-custom/default/bundle.1795718417220-46bb074b-eec4-46f2-a9c6-b53c2163f307.html

## [tooltip-status — @uiable](https://21st.dev/@uiable/components/tooltip-status)

**Назначение:** Подробности системного состояния.

**Урок:** При наведении на статус раскрывать краткий заголовок и конкретную причину предупреждения.

**Доказательство:** Наведение на Warning показало High Memory Usage и описание загрузки 88%. Бандл просмотрен; точные параметры движения этой подсказки не установлены. Бандл: https://cdn.21st.dev/uiable/tooltip-status/default/bundle.1790148033776-17c27a92-7f23-42f9-9f3f-b2997b2a66dc.html

## [motion-tooltip — @sidiora-labs](https://21st.dev/@sidiora-labs/components/motion-tooltip)

**Назначение:** Контекстная подпись кнопки.

**Урок:** Поддерживать разные стороны размещения и лаконичное появление подсказки у триггера.

**Доказательство:** Наведение на Top показало role=tooltip с More context. Код: opacity/scale от .94 до 1 за .18s при появлении и .12s при закрытии; ветвь reduced motion задаёт исходный scale 1. Бандл: https://cdn.21st.dev/sidiora-labs/motion-tooltip/default/bundle.1792636728795-003f774b-98ce-4212-a5a8-82f3d14034e5.html

## [floating-tooltip — @unlumen](https://21st.dev/@unlumen/components/floating-tooltip)

**Назначение:** Подсказки действий в группе.

**Урок:** Для соседних действий можно использовать общую плавающую карточку, если движение не мешает чтению.

**Доказательство:** Наведение на Share показало Share link. Код: opacity/scale .8→1 за .15s, layout spring stiffness 400/damping 25; форма дополнительно зависит от скорости через spring 750/45. Бандл: https://cdn.21st.dev/unlumen/floating-tooltip/default/bundle.1787205834348-2887cfa3-b24d-4f89-9473-4a7596562e81.html

## Ограничения

Снимки подтверждают состояние после одного наведения, а не визуальное качество и длительность движения. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
