# Buttons: тринадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## entry-ring-button

- Страница: https://21st.dev/@ham7a311/components/entry-ring-button
- Задача: Кнопка с реагирующей рамкой
- Вывод: Движение рамки может обозначать место входа указателя.
- Проверка: Live: при hover stroke-dashoffset контура изменился с 0 до −0,58 px. Код: подпись меняет цвет 200 мс, active scale 0,98, reduced motion сокращает переход линии до 1 мс. Кадры не просмотрены. Бандл: https://cdn.21st.dev/ham7a311/entry-ring-button/default/bundle.1792647311103-155632a9-ed65-4cba-8c31-6d6a7c745ce3.html

## neon-tube-button

- Страница: https://21st.dev/@ham7a311/components/neon-tube-button
- Задача: Неоновая акцентная кнопка
- Вывод: Мерцание привлекает внимание, но может отвлекать от частых действий.
- Проверка: Live: hover запустил анимацию ntb-strike. Код: мерцание 700 мс, opacity и текстовая тень 320 мс; reduced motion отключает анимацию. Бандл: https://cdn.21st.dev/ham7a311/neon-tube-button/default/bundle.1793472687372-e3c1d37d-1df7-4b0c-bb5b-1a8ccf955137.html

## ticker-ring-button

- Страница: https://21st.dev/@ham7a311/components/ticker-ring-button
- Задача: Кнопка с бегущей подписью по контуру
- Вывод: Дополнительную информацию нужно дублировать доступным описанием.
- Проверка: Live: startOffset текста изменился с −0,12 до 13,31 за 500 мс. Код: у текста есть aria-describedby, переход цвета 300 мс. Действие бронирования не проверено. Бандл: https://cdn.21st.dev/ham7a311/ticker-ring-button/default/bundle.1793482133600-60d8344a-4be2-459c-adb6-72b9776a2369.html

## dissolve-button

- Страница: https://21st.dev/@ham7a311/components/dissolve-button
- Задача: Подтверждение выполнения
- Вывод: Во время действия сообщать о занятости, а итог показывать на том же месте.
- Проверка: Live: после клика статус Working…. Код: opacity 120 мс, background 200 мс, появление done 360 мс; итог не наблюдался и реальная публикация не проверена. Бандл: https://cdn.21st.dev/ham7a311/dissolve-button/default/bundle.1793482131441-5eb2daae-8650-43f9-9004-328d876287ab.html

## magnetic-button

- Страница: https://21st.dev/@ham7a311/components/magnetic-button
- Задача: Реакция на положение указателя
- Вывод: Отклик на близость указателя может выделять главный призыв.
- Проверка: Live: при наведении --near изменился 0→0,91, --mx до 9,47 px, opacity блика 0→0,91. Код: scale 180 мс и тень 200 мс; клавиатура не проверена. Бандл: https://cdn.21st.dev/ham7a311/magnetic-button/default/bundle.1793472603143-26c7f1f9-074c-47af-a291-8098e51876fe.html

## tally-button

- Страница: https://21st.dev/@ham7a311/components/tally-button
- Задача: Сохранение со счётчиком
- Вывод: Состояние и счётчик должны обновляться вместе.
- Проверка: Live: после клика Save→Saved, 1 299→1 300, кнопка pressed. Код: перелистывание цифр 560 мс, иконка transform 420 мс; reduced motion отключает анимацию. Бандл: https://cdn.21st.dev/ham7a311/tally-button/default/bundle.1792648250900-6e152785-178f-4af7-a170-82ad3fee6138.html
