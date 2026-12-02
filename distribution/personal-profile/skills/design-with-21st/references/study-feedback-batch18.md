# Desktop: загрузка — партия 18

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [darwaza-preloader](https://21st.dev/@kedhareswer/components/darwaza-preloader)

**Задача:** Вступительная заставка портфолио с переходом к странице.

**Решение:** Отделяйте декоративный вступительный счётчик от реальной готовности страницы.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/darwaza-preloader/default/bundle.1792941551488-c4e5985e-af6f-49ae-b96f-630eb2ca6fe6.html изменил LOADING 002→013 за 700 мс; анимации показали 1,5 и 1,8 с. Код содержит живое объявление Ready и контент страницы. Scroll to enter и reduced motion не проверены.

**Движение проверено:** да

## [prism-comet-preloader](https://21st.dev/@kedhareswer/components/prism-comet-preloader)

**Задача:** Графическая заставка с процентом.

**Решение:** Интерактивная заставка должна позволять продолжить с клавиатуры.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/prism-comet-preloader/default/bundle.1791404092658-9e4547db-0bb2-48ae-9267-641a19e27e7c.html изменил 000%→022% за 700 мс. Код демо задаёт durationMs 5200, speed 1,4, loop и обработку Enter/Space; движения задаются в том числе canvas. Клавиатурный ввод, реальная загрузка и reduced motion не проверены.

**Движение проверено:** да

## [amour-sunrise-preloader](https://21st.dev/@kedhareswer/components/amour-sunrise-preloader)

**Задача:** Рисованная заставка с появлением букв.

**Решение:** Для вступительной анимации стоит предусмотреть быстрый переход к содержимому.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/kedhareswer/amour-sunrise-preloader/default/bundle.1791040909783-def39d17-3d47-4f57-93c5-e8dedbe0d732.html stroke-dashoffset буквы изменился с 1 до 0, opacity с 0 до 1 за 2 с. Код демо содержит loop и рисование SVG path. Точная длительность штриха, переход и reduced motion не установлены.

**Движение проверено:** да

## [old-masters-preloader](https://21st.dev/@kedhareswer/components/old-masters-preloader)

**Задача:** Заставка портфолио со счётчиком и пропуском.

**Решение:** Кнопка Skip помогает не задерживать пользователя на длинной постановочной последовательности.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/old-masters-preloader/default/bundle.1792942499179-6aa20718-18d8-4adc-863b-e3f6c7db0fb5.html счётчик изменился 0→11 за 700 мс, работающие анимации показали 90 и 3,6 с. Код демо передаёт иллюстрации в компонент. Кнопка Skip, реальная загрузка и reduced motion не проверены.

**Движение проверено:** да

## [peacock-train-preloader](https://21st.dev/@kedhareswer/components/peacock-train-preloader)

**Задача:** Анимированная заставка портфолио.

**Решение:** Постановочный счётчик не является доказательством реального хода загрузки.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/peacock-train-preloader/default/bundle.1793372133429-b260af26-07ac-461a-855f-3828950e7948.html изменил 000%→070% за 3,5 с. Код демо использует loop, canvas и объявление Loaded; точная длительность и графическая траектория не установлены. Reduced motion не проверен.

**Движение проверено:** да

## [gilded-lotus-preloader](https://21st.dev/@kedhareswer/components/gilded-lotus-preloader)

**Задача:** Заставка с рисованием цветка и счётчиком.

**Решение:** Сохраняйте доступный вариант пропуска заставки и не смешивайте декоративный счётчик с прогрессом операции.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/gilded-lotus-preloader/default/bundle.1793372260021-2887cc0d-9397-435a-a43b-13df7c4ad213.html изменил 000%→056% за 3,5 с. Код демо использует loop и SVG-слои цветка; точная длительность движения не установлена. Skip и reduced motion не проверены.

**Движение проверено:** да
