# Buttons: одиннадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## css-togglebutton

- Страница: https://21st.dev/@adobe/components/css-togglebutton
- Задача: Переключаемая кнопка
- Вывод: Состояние переключателя должно быть доступно через aria-pressed.
- Проверка: Live: Pin после клика получил aria-pressed=true и data-selected. Вычисленный transition фона, тени и scale 200 мс; код применяет состояние selected. Визуальные кадры не просмотрены. Бандл: https://cdn.21st.dev/adobe/css-togglebutton/default/bundle.1792475025748-475a9887-defe-4296-b236-88f7cb5ce14d.html

## v-button-31

- Страница: https://21st.dev/@cnippet-dev/components/v-button-31
- Задача: Набор кнопок и состояний
- Вывод: Унифицированные размеры, варианты и loading упрощают применение в плотном интерфейсе.
- Проверка: Live: доступен набор вариантов и disabled Saving с ролью status; default после клика имеет активный фокус. Вычисленный transition тени 150 мс, код использует transition-shadow. Смена содержимого не проверена. Бандл: https://cdn.21st.dev/cnippet-dev/v-button-31/default/bundle.1795609033919-17642885-678d-483f-80e0-152f5f3f9321.html

## venom-button

- Страница: https://21st.dev/@apfertkz/components/venom-button
- Задача: Декоративная интерактивная кнопка
- Вывод: Сложный эффект должен оставлять само действие понятным и доступным.
- Проверка: Live: клик по DON’T TOUCH принят, подпись осталась прежней. Код содержит canvas и veil с opacity transition 400 мс. Визуальный эффект и завершение не проверены. Бандл: https://cdn.21st.dev/apfertkz/venom-button/default/bundle.1793640766517-7125aef7-e21b-47ce-984b-c1f7e68f17e1.html

## tailwind-button

- Страница: https://21st.dev/@adobe/components/tailwind-button
- Задача: Кнопки разных приоритетов
- Вывод: Отдельные состояния primary, secondary, destructive и disabled помогают различать действия.
- Проверка: Live: Primary после клика получил data-hovered и data-focused; Loading и Disabled доступны как disabled. Вычисленный переход цветов и других свойств 150 мс. Бизнес-действие не проверено. Бандл: https://cdn.21st.dev/adobe/tailwind-button/default/bundle.1792516451082-c32fc6a8-de31-4a02-bc3a-5d0315acbb5d.html

## button-group

- Страница: https://21st.dev/@alexander-rukin/components/button-group
- Задача: Выбор режима отображения
- Вывод: Группа вариантов должна явно сообщать выбранный режим.
- Проверка: Live: клик Grid перенёс checked с List на Grid. Код/вычисленный стиль: переход background, color, border-color по 150 мс. Действие вне демо не проверено. Бандл: https://cdn.21st.dev/alexander-rukin/button-group/default/bundle.1793426043317-4d65e8d2-b4e6-4f41-ac58-0bd57015fe1d.html

## float-button

- Страница: https://21st.dev/@antdesign/components/float-button
- Задача: Плавающее действие
- Вывод: Компактной кнопке нужна содержательная доступная подпись.
- Проверка: Live: после клика кнопка получила фокус, её доступное имя file-text. Вычисленный переход background-color 200 мс; код содержит плавающий компонент. Дальнейшее действие и движение не подтверждены. Бандл: https://cdn.21st.dev/larsen66/float-button/default/bundle.1758088368242.html
