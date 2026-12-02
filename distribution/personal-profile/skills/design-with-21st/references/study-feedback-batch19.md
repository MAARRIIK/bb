# Desktop: загрузка — партия 19

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [neon-katakana-preloader](https://21st.dev/@kedhareswer/components/neon-katakana-preloader)

**Задача:** Неоновая заставка с постановочным счётчиком.

**Решение:** Отделяйте сценический таймер от реального процента готовности.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/neon-katakana-preloader/default/bundle.1790886220613-10a95624-6ef0-4611-a155-71e0d0e5ec1e.html изменил 70%→100% за 2 с; работающие анимации имеют 6 и 7 с. Код демо использует loop. Продолжение и reduced motion не проверены.

**Движение проверено:** да

## [rangoli-preloader](https://21st.dev/@kedhareswer/components/rangoli-preloader)

**Задача:** Заставка с графическим рисунком и счётчиком.

**Решение:** Интерактивная заставка должна иметь понятный путь продолжения для клавиатуры.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/rangoli-preloader/default/bundle.1791793862109-dc34b57d-b38a-435e-8913-ada715af5eeb.html изменил 000%→010% за 2 с. Код использует canvas, loop и Enter/Space на progressbar. Точная длительность рисунка, клавиатура и reduced motion не проверены.

**Движение проверено:** да

## [saffron-gaze-preloader](https://21st.dev/@kedhareswer/components/saffron-gaze-preloader)

**Задача:** Постановочная заставка портфолио.

**Решение:** Указывайте, что счётчик демонстрационный, если он не связан с загрузкой.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/saffron-gaze-preloader/default/bundle.1793372323027-e5f37ffc-42d8-4e39-b145-325eb4cc326f.html изменил LOADING 0%→24% за 2 с; видимая анимация имела длительность 1,3 с. Код демо задаёт loop. Продолжение и reduced motion не проверены.

**Движение проверено:** да

## [skeleton-key-preloader](https://21st.dev/@kedhareswer/components/skeleton-key-preloader)

**Задача:** Интерактивное вступление с ключом.

**Решение:** Для жестового вступления нужен доступный клавиатурный путь к содержимому.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/skeleton-key-preloader/default/bundle.1792583051722-ac13d810-4f3c-45be-a07d-38d043686188.html изменил LOADING 000%→044% за 2 с; анимации имели длительности 700 и 420 мс. Код демо задаёт durationMs 5400 и loop, содержит кнопку Turn the key. Её действие и reduced motion не проверены.

**Движение проверено:** да

## [stardust-stage-preloader](https://21st.dev/@kedhareswer/components/stardust-stage-preloader)

**Задача:** Многофазная сценическая заставка.

**Решение:** Подписи фаз могут объяснять последовательность, но не гарантируют реальную работу.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/stardust-stage-preloader/default/bundle.1790928556779-33cad03c-40a2-42dd-ae58-7be4c783c03c.html изменил 000 / Gathering starlight на 046 / Charting the orbit за 2 с; две анимации имеют 60 и 3,6 с. Код демо использует loop. Завершение и reduced motion не проверены.

**Движение проверено:** да

## [venom-vial-preloader](https://21st.dev/@kedhareswer/components/venom-vial-preloader)

**Задача:** Интерактивная графическая заставка.

**Решение:** Подсказка действия и альтернативный ввод важны для интерактивного вступления.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/kedhareswer/venom-vial-preloader/default/bundle.1793372196200-8b7e1059-709a-42af-ab96-1f51da1b4d05.html показал Brewing again и Tug the gem; текст не изменился за 2 с. Код использует canvas, loop и обработчики pointer и keyboard; движение canvas, действие и reduced motion не проверены.

**Движение проверено:** нет
