# Desktop: прогресс — партия 11

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [progress-with-value](https://21st.dev/@arihantcodes_1f7b8c4d/components/progress-with-value)

**Задача:** Полоса прогресса с подписью у края заполнения.

**Решение:** Число рядом с заполнением связывает значение и визуальное положение.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/arihantcodes_1f7b8c4d/progress-with-value/default/bundle.1784684089296-0747433d-fca9-428a-a8a0-ef895319fa67.html изменил 0%→10% за 2,5 с. Код демо проходит заданный массив значений раз в секунду, полоса использует transition-all; длительность перехода не установлена. Reduced motion и реальные данные не проверены.

## [modern-verticle-progress](https://21st.dev/@bucharitesh/components/modern-verticle-progress)

**Задача:** Вертикальный индикатор измеряемого прогресса.

**Решение:** Число необходимо связывать с реальным значением, даже если используется необычное вертикальное заполнение.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/bucharitesh/modern-verticle-progress/default/bundle.1753477937932.html показал 0%→11% за 1,2 с. Код демо увеличивает значение на 1 каждые 100 мс; высота и цвет имеют переход 300 мс. Предел и reduced motion не проверены.

## [circular-progress](https://21st.dev/@crysta1221/components/circular-progress)

**Задача:** Круговой прогресс с определённым и неопределённым состоянием.

**Решение:** Неопределённый прогресс не должен объявлять числовое значение.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/crysta1221/circular-progress/default/bundle.1794509867141-13320028-3f6a-4b3d-a8b8-dd3e9c1f964d.html SVG path волнистого неопределённого варианта появился и изменялся через requestAnimationFrame. Код четырёх вариантов задаёт role progressbar и опускает aria-valuenow при null; длительность цикла и reduced motion не установлены.

## [circular-progress](https://21st.dev/@diceui/components/circular-progress)

**Задача:** Круговой индикатор с числовым значением.

**Решение:** Передавайте число и состояние через progressbar, а декоративное кольцо скрывайте от экранного диктора.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/diceui/circular-progress/default/bundle.1786705771377-979bf81a-8925-494c-97f1-81fbd0fd3067.html изменил 0%→14% за 1,2 с. Код демо увеличивает на 2 каждые 150 мс, кольцо использует transition 300 мс ease-in-out; для неопределённого случая предусмотрен motion-reduce. Сам режим не проверен.

## [progress-fold-button](https://21st.dev/@lucasbassetti/components/progress-fold-button)

**Задача:** Кнопка с раскрытием слоя прогресса.

**Решение:** Геометрия hover может обозначать дополнительный слой, но реальный прогресс должен приходить от операции.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/lucasbassetti/progress-fold-button/default/bundle.1790349927430-5602b042-9b80-438e-9971-ec76000d7ad9.html наведение на Publish изменило transform передней грани с identity на rotateX 35°. Код задаёт 0,2 с для грани, 0,25 с для заполнения и отключение при reduced motion. Состояние loading и reduced motion не проверены.

## [progress-button](https://21st.dev/@joseestevez520/components/progress-button)

**Задача:** Кнопка экспорта с процентом и подтверждением.

**Решение:** Показывайте доступное busy и завершение, не допуская повторного запуска во время работы.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/joseestevez520/progress-button/default/bundle.1793440785717-d1c00dfe-ca91-4346-b92d-a12bd561aaa5.html Export перешёл в Exporting 0%, затем Exported за 3,5 с. Код демо добавляет 9 каждые 250 мс, пружина заполнения stiffness 22 damping 12, морф текста 350 мс; итог сбрасывается через 2 с. Reduced motion и реальный экспорт не проверены.
