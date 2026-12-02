# Desktop: загрузка — партия 7

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [loader-cli-spinner](https://21st.dev/@elements-/components/loader-cli-spinner)

**Задача:** Строки активности в терминальном выводе.

**Решение:** Разные символы активности можно связать с названиями конкретных этапов без ложного процента.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/elements-/loader-cli-spinner/default/bundle.1784366532450-4628a890-b52e-4dae-afbf-53e0ff13e70b.html за 500 мс сменил символы в Resolving dependencies и Building modules. Код: braille-spin меняет кадр каждые 80 мс, line-dash — 130 мс; aria-label Loading. Reduced motion и завершение не проверены.

## [loader-glitch-text](https://21st.dev/@elements-/components/loader-glitch-text)

**Задача:** Декоративная индикация ожидания текстом.

**Решение:** Сохраняйте доступное неизменное название, если видимый текст намеренно искажается.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/elements-/loader-glitch-text/default/bundle.1784365049395-b6731912-5b32-437d-a859-952275ddaff1.html изменил LOADING на искажённые символы за 500 мс. Код medium: два случайных символа каждые 150 мс, восстановление через 50–100 мс; два слоя clip-path анимируются за 2 с linear alternate-reverse. Reduced motion не проверен.

## [loader-helix](https://21st.dev/@elements-/components/loader-helix)

**Задача:** Три варианта индикатора ожидания в виде спирали.

**Решение:** Фазовое смещение точек позволяет создать непрерывное движение, не сообщая измеренного прогресса.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/elements-/loader-helix/default/bundle.1784377377368-aa225c9d-fb0a-4306-8b91-523a55332a5a.html за 400 мс transform точки изменился с scale 0,73 и x 3,98 px до scale 0,97 и x 11,02 px. Код и computed style подтверждают цикл 2 с ease-in-out; демо показывает dna, ribbon и minimal. Reduced motion не проверен.

## [loader-morphing-blob](https://21st.dev/@elements-/components/loader-morphing-blob)

**Задача:** Декоративный индикатор ожидания с изменением формы.

**Решение:** Для неопределённого ожидания абстрактная форма может сообщать активность, но не результат операции.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/elements-/loader-morphing-blob/default/bundle.1784367958047-1a6bd0ff-2dcd-4a76-a3d8-055401273d11.html за 400 мс изменились transform и border-radius. Код: цикл формы, масштаба и поворота 5 с easeInOut; внутренний градиент Aurora вращается 8 с linear. Reduced motion и производительность не проверены.

## [loader-signal-bars](https://21st.dev/@elements-/components/loader-signal-bars)

**Задача:** Неопределённая загрузка в виде сигнальных полос.

**Решение:** Разные ритмы помогают отличать визуальные варианты, но не выражают реальную долю работы.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/elements-/loader-signal-bars/default/bundle.1786705753779-91dc56a4-0c46-46e5-96ce-8116f174612f.html scaleY полосы за 400 мс изменился с 0,60 до 0,70. Код: Equalizer 0,8–1,3 с с задержкой i×0,1 с, Waveform 1,2 с с задержкой i×0,15 с, Heartbeat 1,5 с; все ease-in-out и бесконечно. Reduced motion не проверен.

## [loader-terminal-decode](https://21st.dev/@elements-/components/loader-terminal-decode)

**Задача:** Текстовый индикатор ожидания в терминальном стиле.

**Решение:** Текст состояния остаётся доступным экранному диктору, пока декоративные символы преобразуются.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/elements-/loader-terminal-decode/default/bundle.1784762281215-d9dffa81-7495-4b6d-9b61-7af77b8d5070.html случайные знаки сменились на LOADING за 500 мс. Код разрешает по символу каждые 30 мс и повторяет через 1500 мс, меняет цвет за 150 мс; aria-label хранит исходный текст. Reduced motion не проверен.
