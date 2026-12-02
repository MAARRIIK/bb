# Desktop: прогресс — партия 10

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [staged-progress-bar](https://21st.dev/@dhxwhy/components/staged-progress-bar)

**Задача:** Отслеживание этапов задач с ошибкой и повтором.

**Решение:** Показывайте текущий этап и возможность повтора рядом с конкретной ошибкой.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/dhxwhy/staged-progress-bar/default/bundle.1791683637756-2878d8bb-ec82-4401-855d-ac60d6528a87.html за 1,5 с перешёл Build 27%→Test 55%, import от Retry scan к Scan 47%. Код демонстрации моделирует прогресс и повтор; длительность движения отдельных элементов не установлена, reduced motion не проверен.

## [uploadthing-progress](https://21st.dev/@elements-/components/uploadthing-progress)

**Задача:** Линейный, круговой и компактный прогресс загрузки.

**Решение:** Одинаковое значение можно представить разной геометрией, сохраняя семантику progressbar.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/elements-/uploadthing-progress/default/bundle.1784365043344-9097bf05-781c-4335-9b88-953583421c88.html показал 0%→28% во всех трёх представлениях за 1,5 с. Код демо добавляет 4% каждые 200 мс, сбрасывает после 100; заполнение и кольцо имеют переход 300 мс ease-out. Reduced motion и реальная загрузка не проверены.

## [progress-tracker](https://21st.dev/@flohoeller/components/progress-tracker)

**Задача:** Чеклист этапов с общим счётчиком.

**Решение:** Обновляйте общее количество одновременно с изменением состояния отдельной задачи.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/flohoeller/progress-tracker/default/bundle.1792641998941-917ecb23-b354-41fc-81d4-fbf068814cf0.html отметка Connect your imported tools изменила 1/5 на 2/5. Код: pop галочки 560 мс, рисование штриха 420 мс с задержкой 160 мс; reduced motion отключает анимации. Снятие отметки и сам режим reduced motion не проверены.

## [delivery-progress](https://21st.dev/@ibrandify/components/delivery-progress)

**Задача:** История этапов доставки с раскрытием деталей.

**Решение:** Отделяйте текущий этап доставки от выбранного для просмотра исторического этапа.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ibrandify/delivery-progress/default/bundle.1791660634828-0c976e3b-f726-43d2-965f-99497d8a2b86.html Order confirmed раскрыл детали, а текущим остался Out for delivery. Код задаёт fade-in деталей 150 мс и переход заполнения 300 мс. Переключение реального этапа и reduced motion не проверены.

## [save-with-progress](https://21st.dev/@ibrandify/components/save-with-progress)

**Задача:** Кнопка сохранения с прогрессом и результатом.

**Решение:** Меняйте подпись, доступность кнопки и статус вместе с ходом сохранения.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/ibrandify/save-with-progress/default/bundle.1791400850513-7f8b4a47-73ba-48da-b39d-d9eb66f585bf.html после нажатия показал Saving changes 0% и busy, затем Changes saved и Your draft is up to date. Код задаёт переход stroke-dashoffset 120 мс linear и финальную анимацию 200 мс. Ошибка и reduced motion не проверены.

## [progress-button](https://21st.dev/@ruixen.ui/components/progress-button)

**Задача:** Кнопка действия с временным состоянием и результатом.

**Решение:** На время действия блокируйте повторное нажатие и показывайте итог, связывая таймер с реальным результатом.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/ruixen.ui/progress-button/default/bundle.1758555306091.html Upload перешёл в disabled Processing, затем Done примерно через 3 с. Код демо имитирует действие таймером 3000 мс, обновляет полосу каждые 100 мс и использует переход ширины 100 мс linear; результат сбрасывается через 1500 мс. Реальная загрузка и reduced motion не проверены.
