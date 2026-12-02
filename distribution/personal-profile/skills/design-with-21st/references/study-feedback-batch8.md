# Desktop: загрузка — партия 8

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [composer-loader](https://21st.dev/@boardui/components/composer-loader)

**Задача:** Индикация активности вокруг поля ввода.

**Решение:** Ограничьте анимацию рамкой поля, сохраняя текст и элементы управления читаемыми.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/boardui/composer-loader/default/bundle.1794484749012-fab7bba5-c38d-4e1f-a217-4f9d0a650ad6.html за 3,5 с изменил opacity анимированного слоя с 1 на 0. Код демонстрации переключает active каждые 3200 мс, opacity за 450 мс; обводка повторяет цикл 4,5 с linear. Кнопки без доступных названий; reduced motion не проверен.

## [thinking-loader](https://21st.dev/@flohoeller_5a53e102/components/thinking-loader)

**Задача:** Индикация этапов ответа ассистента.

**Решение:** Текущая фаза объясняет ожидание лучше общего спиннера, если связана с настоящей работой.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/flohoeller_5a53e102/thinking-loader/default/bundle.1793288516576-6c59abec-3f7e-4c7d-8851-941dbcafafc8.html Thinking сменилось на Searching the web за 2,5 с. Код демо переключает пять фаз каждые 2000 мс, затем done на 2600 мс; CSS предусматривает reduced motion. Состояние done и reduced motion не проверены в браузере.

## [ai-loader](https://21st.dev/@beratberkayg/components/ai-loader)

**Задача:** Полноэкранный индикатор генерации.

**Решение:** Декоративная анимация может обозначать ожидание, но полноэкранное перекрытие стоит применять только когда блокировка оправдана.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/beratberkayg/ai-loader/default/bundle.1755295921632.html матрица поворота круга изменилась за 400 мс. Код: круг 5 с linear бесконечно, буквы 3 с с задержкой i×0,1 с. Завершение, доступное имя и reduced motion не проверены.

## [outcome-spinner-loader](https://21st.dev/@dhxwhy/components/outcome-spinner-loader)

**Задача:** Обратная связь от ожидания к успеху или ошибке.

**Решение:** Завершайте индикатор конкретным результатом и текстом ошибки; прогресс уместен только там, где он измеряется.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/dhxwhy/outcome-spinner-loader/default/bundle.1791681009575-fb2f1da9-1783-446c-88cf-158fececab3e.html за 6 с перешёл от Ready to upload / Unsaved changes / Sync paused к Upload complete / Saved / Sync failed · offline. Код демонстрации задаёт кнопке Save changes ожидание 1600 мс; параметры анимации значка не установлены, reduced motion не проверен.

## [card-stack-loader](https://21st.dev/@daiwiikharihar/components/card-stack-loader)

**Задача:** Декоративная стопка этапов загрузки.

**Решение:** Последовательность карточек может передавать активность, однако названия этапов не доказывают реального хода операции.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/daiwiikharihar/card-stack-loader/default/bundle.1785731068140-5a547e03-bb39-4839-be8e-5c41b1778d9b.html transform карточек изменился за 500 мс. Код циклически переставляет карточку каждые 1800 мс, использует spring stiffness 300 damping 24; вход x −120 px, выход x +120 px. Reduced motion и реальные этапы не проверены.

## [loader](https://21st.dev/@asanshay/components/loader)

**Задача:** Абстрактный графический индикатор ожидания.

**Решение:** Шейдерные варианты дают разные визуальные ритмы, но требуют проверки стоимости отрисовки и текстового состояния.

**Свидетельство и границы:** 02.12.2026: на двух снимках живого bundle https://cdn.21st.dev/asanshay/loader/default/bundle.1789787689571-a11346cd-a821-4b71-af27-57eb831e1e0d.html формы и внутренние узоры изменились. Код отрисовывает canvas через requestAnimationFrame, время увеличивается со speed 1; фиксированная длительность цикла не установлена. Reduced motion, доступное имя и производительность не проверены.
