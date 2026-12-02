# Desktop: загрузка — партия 20

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [ember-petal-preloader](https://21st.dev/@kedhareswer/components/ember-petal-preloader)

**Задача:** Сценическая заставка с графическими цветами.

**Решение:** Для постановочной загрузки предоставьте понятный путь продолжения и не приписывайте счётчику реальную точность.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/ember-petal-preloader/default/bundle.1792941432459-297d3155-bf90-46b0-8a87-332a07ad1122.html изменил 60%→91% за 1,5 с; работающие анимации показали 18 и 7 с. Код демо использует loop, SVG и обработку Enter/Space. Действие и reduced motion не проверены.

**Движение проверено:** да

## [vinyl-halftone-preloader](https://21st.dev/@kedhareswer/components/vinyl-halftone-preloader)

**Задача:** Заставка портфолио с этапами и счётчиком.

**Решение:** Постановочные стадии должны отличаться от реального статуса загрузки.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/vinyl-halftone-preloader/default/bundle.1792313414523-90f6eb05-6c63-42f5-83b5-d5e4d6586b22.html изменил Loading000→Loading044 за 1,5 с; наблюдались анимации 900 мс. Код демо задаёт loop и активирует Play в состоянии ready. Действие Play и reduced motion не проверены.

**Движение проверено:** да

## [pixel-arc-loader](https://21st.dev/@httpsdesign-layercomja/components/pixel-arc-loader)

**Задача:** Типографический экран ожидания.

**Решение:** Скройте декоративные повторы букв от экранного диктора и сохраните единый статус.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/httpsdesign-layercomja/pixel-arc-loader/default/bundle.1788489271230-a14086a1-9f5d-4520-a4e8-3d9652e268d7.html анимации продвинулись на 1,5 с с длительностью 1420 мс. Код задаёт волну translate3d cubic-bezier(0.22,1,0.36,1), status Loading и отключение при reduced motion. Сам режим не проверен.

**Движение проверено:** да

## [circle-reveal-loader](https://21st.dev/@goodmotion/components/circle-reveal-loader)

**Задача:** Круговое раскрытие содержимого страницы.

**Решение:** Переход раскрытия должен завершаться реальным доступом к содержимому.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/goodmotion/circle-reveal-loader/default/bundle.1794404968659-9fa0d8e2-2a0a-4a52-bc5f-7aed09c170db.html показал заголовок loading screen. Код задаёт последовательные clip-path и mask через GSAP: duration 0,85 с, overlap 0,58 с, power3.inOut. Визуальный переход при измерении не захвачен; reduced motion не проверен.

**Движение проверено:** нет

## [counter-loader](https://21st.dev/@mdafsarx/components/counter-loader)

**Задача:** Декоративный счётчик из геометрических элементов.

**Решение:** Добавьте доступное название процесса к чисто графическому индикатору.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/mdafsarx/counter-loader/default/bundle.1760313326281.html анимации продвинулись на 1,5 с с длительностью 10 с. Код CSS задаёт циклические translateX для элементов. Точный рисунок, доступный статус и reduced motion не проверены.

**Движение проверено:** да

## [loader](https://21st.dev/@michaelvereb/components/loader)

**Задача:** Набор спиннера, точек и пульса для ожидания.

**Решение:** Для каждого варианта добавляйте название операции и различайте ожидаемый процесс и измеренный прогресс.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/michaelvereb/loader/default/bundle.1792650005427-b37cd023-1e8b-4b81-84d3-5aa20b2fa520.html анимации продвинулись на 1,5 с, с длительностями 1 и 1,4 с. Код содержит варианты spinner, dots, pulse и progress; демо без текстовых меток. Reduced motion не проверен.

**Движение проверено:** да
