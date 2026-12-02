# Desktop: загрузка — партия 26

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [spinner-bars-scale](https://21st.dev/@uiable/components/spinner-bars-scale)

**Задача:** Компактный индикатор ожидания из трёх столбиков.

**Решение:** Сдвиг фаз придаёт простым полоскам ритм, а status предоставляет текстовое название.

**Свидетельство и границы:** Живой https://cdn.21st.dev/uiable/spinner-bars-scale/default/bundle.1790075324507-9b0d4be4-2ac7-4c6e-8604-836af56374f8.html: status Loading, масштабы изменились за 500 мс; код scaleY 0,5–1,2–0,5 и opacity 0,5–1–0,5 за 1 с easeInOut, задержки 0/0,2/0,4 с, бесконечно. Reduced motion и реальная загрузка не проверены.

**Движение проверено:** да

## [uiable-spinner-border-warning](https://21st.dev/@uiable/components/uiable-spinner-border-warning)

**Задача:** Цветной кольцевой индикатор ожидания.

**Решение:** Разрыв в рамке делает вращение заметным даже у небольшой формы.

**Свидетельство и границы:** Живой https://cdn.21st.dev/uiable/uiable-spinner-border-warning/default/bundle.1784369334177-8e26fc7f-df31-4c5d-9f2a-0e888284aa6b.html: status с Loading, transform изменился; CSS spin длится 1 с. Кривая, значение цвета, reduced motion и реальная загрузка не проверены.

**Движение проверено:** да

## [uiable-spinner-button](https://21st.dev/@uiable/components/uiable-spinner-button)

**Задача:** Заблокированная кнопка в состоянии ожидания.

**Решение:** Текст рядом с индикатором делает временно недоступное действие понятнее.

**Свидетельство и границы:** Живой https://cdn.21st.dev/uiable/uiable-spinner-button/default/bundle.1784762340588-20f81c51-1445-43e2-a83b-0066c5f5e96b.html: две disabled-кнопки, одна с видимым Loading; transform менялся, spin 1 с. Демо статически задаёт disabled; переходы, reduced motion и реальная операция не проверены.

**Движение проверено:** да

## [spinner](https://21st.dev/@wensity/components/spinner)

**Задача:** Ожидание с видимым описанием операции.

**Решение:** Текст Loading components придаёт простому спиннеру контекст; анимация ограничена системной настройкой движения.

**Свидетельство и границы:** Живой https://cdn.21st.dev/wensity/spinner/default/bundle.1789788344567-6744ce0f-b4be-4c2a-9201-d29b2676b255.html: status Loading components; transform изменился, spin 680 мс. Код задаёт 360° linear infinite внутри prefers-reduced-motion: no-preference; режим reduce и реальная загрузка не проверены.

**Движение проверено:** да

## [ios-spinner](https://21st.dev/@yadwinder/components/ios-spinner)

**Задача:** Малый индикатор ожидания из радиальных штрихов.

**Решение:** Фазовое изменение штрихов создаёт ощущение вращения без перемещения всей фигуры.

**Свидетельство и границы:** Живой https://cdn.21st.dev/bundled/572.html: spinner-blade продвинулся на 500 мс при длительности 1 с; transform отдельных штрихов остаётся фиксированным. Keyframes, доступная подпись, reduced motion и реальная загрузка не проверены.

**Движение проверено:** да

## [bars-spinner](https://21st.dev/@tom_ui/components/bars-spinner)

**Задача:** Ожидание с радиальными полосками.

**Решение:** Двенадцать штрихов с последовательным затуханием создают знакомый индикатор.

**Свидетельство и границы:** Живой https://cdn.21st.dev/larsen66/bars-spinner/default/bundle.1773077357524.html: время анимаций выросло на 483 мс; код задаёт opacity 1–0,15, 1,2 с linear infinite и задержки −1,2…−0,1 с. Подпись, reduced motion и реальная загрузка не проверены.

**Движение проверено:** да
