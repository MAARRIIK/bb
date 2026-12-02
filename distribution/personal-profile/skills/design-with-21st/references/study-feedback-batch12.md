# Desktop: прогресс — партия 12

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [progress-bar](https://21st.dev/@ddoemonn/components/progress-bar)

**Задача:** Переход от неопределённой подготовки к измеряемой загрузке.

**Решение:** Показывайте подпись подготовки, пока процент неизвестен, затем переключайтесь на измеренное значение.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/ddoemonn/progress-bar/default/bundle.1785474579070-73d143e8-a76a-49a1-b9a2-48e2be85a757.html перешёл от Sizing к 22% за 1,5 с. Код: неопределённый сегмент 1,25 с easeInOut, затем spring stiffness 210 damping 34; reduced motion задаёт нулевую длительность. Завершение и reduced motion не проверены.

## [progress](https://21st.dev/@f0rextasy/components/progress)

**Задача:** Полоса печати с движущимися полосами.

**Решение:** Анимация внутри заполнения сообщает активность, а отдельное число — значение прогресса.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/f0rextasy/progress/default/bundle.1792639366825-92bf98a4-fbd9-46f0-aa55-672d03c3f864.html анимация полос продвинулась на 500 мс при статичном 72%. Код задаёт цикл 1,2 с linear и изменение ширины 300 мс. Реальное изменение значения и reduced motion анимации полос не проверены.

## [progress-bar](https://21st.dev/@jatin-yadav05/components/progress-bar)

**Задача:** Сегментированный прогресс с демонстрационным ползунком.

**Решение:** Сегменты могут обозначать приблизительное заполнение, если рядом видно точное число.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/jatin-yadav05/progress-bar/default/bundle.1765554123732.html анимировал 0%→80% при начальной загрузке. Код: интерполяция 800 мс с cubic ease-out, сегменты transition 500 мс с задержкой i×20 мс. Ручная смена ползунка и reduced motion не проверены.

## [radial-progress](https://21st.dev/@kanchanasw/components/radial-progress)

**Задача:** Круговой показатель с анимированными штрихами.

**Решение:** Декоративная волна не должна менять смысл числового значения.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/kanchanasw/radial-progress/default/bundle.1793426121572-be84a456-9383-4e85-a881-fffc6c0c4062.html координаты и opacity SVG-штриха изменились за 500 мс при 75%. Код задаёт waveSpeed 2 с и интерполяцию значения 420 мс. Изменение значения и reduced motion не проверены.

## [r-progress](https://21st.dev/@edwinvakayil/components/r-progress)

**Задача:** Линейный и круговой варианты прогресса загрузки.

**Решение:** Разные формы должны представлять одно и то же значение операции.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/edwinvakayil/r-progress/default/bundle.1788812931723-469df4d0-1579-4bdc-8db8-7d02d83e8651.html изменил Uploading files 0%→10% за 1,5 с. Код демо добавляет 10 каждые 800 мс и сбрасывает после 100; неопределённое кольцо вращается 1,15 с linear. Переход к 100 и reduced motion не проверены.

## [questionnaire-segmented-progress](https://21st.dev/@sean0205/components/questionnaire-segmented-progress)

**Задача:** Индикатор этапов опроса.

**Решение:** Название текущего шага вместе с номером помогает ориентироваться при последовательном вводе.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/sean0205/questionnaire-segmented-progress/default/bundle.1790120031153-9fdca178-5eb8-4b11-bfa8-9c4fb943458b.html выбор A warehouse table и Next изменили Step 1 of 4 - Source на Step 2 of 4 - Volume. Код формирует aria-valuetext и четыре сегмента; явные параметры анимации сегментов не установлены. Возврат и reduced motion не проверены.
