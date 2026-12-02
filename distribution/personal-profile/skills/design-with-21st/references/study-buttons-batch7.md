# Buttons: седьмая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## eink-button

- Страница: https://21st.dev/@alexisroe/components/eink-button
- Задача: Высококонтрастная кнопка для интерфейса
- Вывод: Инверсия цветов при нажатии даёт ясную обратную связь без сложной анимации.
- Проверка: Live: заполненная кнопка при удержании сменила фон с чёрного на белый, после отпускания вернулась к чёрному. Код: отдельные :active стили filled, outlined и naked; временной анимации в проверенном состоянии не обнаружено. Бандл: https://cdn.21st.dev/alexisroe/eink-button/default/bundle.1793472855273-8cd3bdc3-73ac-41fc-b652-b15054affbbb.html

## bg-animated-button

- Страница: https://21st.dev/@cult-ui/components/bg-animated-button
- Задача: Декоративный вращающийся фон
- Вывод: Движущийся градиент может выделять кнопку; постоянную анимацию стоит применять выборочно.
- Проверка: Live: у варианта spin вычисленная матрица поворота изменилась за 300 мс. Код: spin 4 с linear infinite; в демо также варианты 2 и 8 с и pulse. Действие не проверено. Бандл: https://cdn.21st.dev/larsen66/bg-animated-button/default/bundle.1750442155631.html

## save-button

- Страница: https://21st.dev/@Adurotimi/components/save-button
- Задача: Анимированное сохранение
- Вывод: Показать ожидание непосредственно в кнопке и удерживать ширину.
- Проверка: Live: после клика Save→Saving..., вращался значок, ширина оставалась 150 px; через 1,5 с ещё Saving.... Код: смена подписи 200 мс, hover scale 1,05, tap 0,95. Успех и фактическое сохранение не проверены. Бандл: https://cdn.21st.dev/Adurotimi/save-button/default/bundle.1785355010666-97ba732f-0dc3-4136-a5b3-88fc3371c10b.html

## copy-button

- Страница: https://21st.dev/@cubby-ui/components/copy-button
- Задача: Копирование в буфер
- Вывод: Сообщать о результате и сохранять доступное имя кнопки.
- Проверка: Live: после клика статус Copied to clipboard, кнопка временно disabled, слои значков сменили opacity. Код: scale/opacity/filter 300 мс, у кнопки aria-label Copy to clipboard. Содержимое буфера не проверено. Бандл: https://cdn.21st.dev/cubby-ui/copy-button/default/bundle.1789818726749-f2ef2d9b-c401-4e96-a6fc-2d3f6d1600c2.html

## tide-download-button

- Страница: https://21st.dev/@codeandchill/components/tide-download-button
- Задача: Круговой индикатор загрузки
- Вывод: Показывать прогресс и текстовый статус во время длительной операции.
- Проверка: Live: после клика aria-busy и progressbar, статус Receiving…, процент вырос с 0 до 56. Код: durationMs 3000, holdMs 2000, reduced motion отключает CSS переходы. Реальная загрузка файла не проверена. Бандл: https://cdn.21st.dev/codeandchill/tide-download-button/default/bundle.1795716298346-e4946bd9-0db6-40d7-aed9-6db62ff054ed.html

## parachute-download-button

- Страница: https://21st.dev/@codeandchill/components/parachute-download-button
- Задача: Индикатор загрузки с изменением формы
- Вывод: Переход от кнопки к прогрессу позволяет удерживать внимание на одной операции.
- Проверка: Live: после клика кнопка disabled, появился progressbar; значение выросло с 4% до 58%. Код: demo duration 2800 мс, появление состояния Complete 400 мс, reduced motion сокращает CSS переходы. Завершение и файл не проверены. Бандл: https://cdn.21st.dev/codeandchill/parachute-download-button/default/bundle.1795715999469-c83d95be-2713-4985-8db1-0aa5f996ad25.html

## Непроверенный кандидат

- Magnetic Button: ссылка на опубликованный бандл не обнаружена на странице; исключён из партии.
