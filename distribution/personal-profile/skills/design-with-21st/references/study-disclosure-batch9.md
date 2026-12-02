# Исследование disclosure-компонентов 21st: партия 9

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла. У одного изображения изменение состояния не подтверждено.

## [accordion-14 — @felipemenezes098](https://21st.dev/@felipemenezes098/components/accordion-14)

**Назначение:** Массовое раскрытие шагов.

**Урок:** Добавлять раскрыть и свернуть всё для длинного набора разделов.

**Доказательство:** Клик Expand all раскрыл все шаги и отключил эту кнопку. Код: accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/felipemenezes098/accordion-14/default/bundle.1787124679158-444bcf62-f7f2-4b86-810b-c7e948c92f37.html

## [liquid-glass-accordion — @gughigug](https://21st.dev/@gughigug/components/liquid-glass-accordion)

**Назначение:** FAQ с декоративной жидкой поверхностью.

**Урок:** При декоративном фоне сохранять читаемый заголовок и возможность отключения движения.

**Доказательство:** Клик Is the water real? открыл второй ответ и закрыл первый. Код: opacity ответа .4s с задержкой .1s, transform .5s с задержкой .06s; reduced motion отключает переходы и анимацию. Бандл: https://cdn.21st.dev/gughigug/liquid-glass-accordion/default/bundle.1793984886731-3886b7a1-2b77-417c-aa18-20e754dbc926.html

## [feature-accordion-section — @ruixen.ui](https://21st.dev/@ruixen.ui/components/feature-accordion-section)

**Назначение:** Раскрывающиеся возможности продукта.

**Урок:** В заголовке сочетать название и число, а детали с изображением открывать по запросу.

**Доказательство:** Клик AI-Powered Automation открыл region с описанием. Код бандла определяет accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/ruixen.ui/feature-accordion-section/default/bundle.1755338980061.html

## [country-accordion — @makviesainte](https://21st.dev/@makviesainte/components/country-accordion)

**Назначение:** Расширение списка стран по региону.

**Урок:** Для длинного списка сначала показывать несколько элементов и раскрывать остальные локально.

**Доказательство:** Клик Show all у Europe добавил Spain, Netherlands, Belgium и Switzerland, кнопка стала Show less. Код: height/opacity .4s, поворот плюса .25s. Бандл: https://cdn.21st.dev/makviesainte/country-accordion/default/bundle.1776721948777.html

## [icon-accordion — @nextjsshop](https://21st.dev/@nextjsshop/components/icon-accordion)

**Назначение:** Панели возможностей с иконками.

**Урок:** Сохранять названия и краткое описание до раскрытия подробностей; проверить семантику управляющего элемента.

**Доказательство:** Клик Views показал дополнительное содержание. Заголовок в снимке — generic с cursor pointer, а не кнопка: клавиатурное управление не проверено. Код: height/opacity .3s easeInOut, поворот индикатора .2s. Бандл: https://cdn.21st.dev/nextjsshop/icon-accordion/default/bundle.1756722427586.html

## [interactive-image-accordion — @minhxthanh](https://21st.dev/@minhxthanh/components/interactive-image-accordion)

**Назначение:** Галерея сценариев с изображениями.

**Урок:** Проверять доступную семантику и выбранное состояние интерактивных изображений.

**Доказательство:** Клик AI Image Generation выполнен; в снимке доступной структуры состояние до и после не изменилось, поэтому раскрытие не подтверждено. В CSS присутствует duration-700, но её связь с действием не установлена. Бандл: https://cdn.21st.dev/minhxthanh/interactive-image-accordion/default/bundle.1788797504559-62bd40d7-a17f-42ed-8d25-fbea892998fc.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
