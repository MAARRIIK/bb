# Buttons: двенадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## pagination-button-group

- Страница: https://21st.dev/@cnippet-dev/components/pagination-button-group
- Задача: Переход между страницами
- Вывод: Группировать номера страниц и стрелки с понятными именами.
- Проверка: Live: клик на 2 сфокусировал кнопку; в снимке смена выбранной страницы не подтверждена. Код: transition-colors; вычисленная длительность 150 мс. Переход данных не проверен. Бандл: https://cdn.21st.dev/cnippet-dev/pagination-button-group/default/bundle.1789973255100-15d479e7-2ab0-4da4-b5cd-48c885359726.html

## animated-button

- Страница: https://21st.dev/@beratberkayg/components/animated-button
- Задача: Кнопка-ссылка
- Вывод: Использовать реакцию фона и рамки, сохраняя понятное имя перехода.
- Проверка: Live: hover изменил фон на белый с opacity около 0,2. Код: transition-all 300 мс; элемент — ссылка с role=button, цель открывается в новой вкладке. Целевой сайт не проверен. Бандл: https://cdn.21st.dev/beratberkayg/animated-button/default/bundle.1755201508654.html

## button-4

- Страница: https://21st.dev/@beratberkayg/components/button-4
- Задача: Выбор варианта
- Вывод: Для взаимоисключающих вариантов сообщать выбранное состояние и подписи.
- Проверка: Live: клик по первому radio установил checked. Код демо использует input type=radio; параметры визуальной анимации не подтверждены. В снимке у radio нет доступного имени. Бандл: https://cdn.21st.dev/beratberkayg/button-4/default/bundle.1755544271432.html

## astryx-chat-send-button

- Страница: https://21st.dev/@Astryxdesign/components/astryx-chat-send-button
- Задача: Отправка и остановка ответа
- Вывод: Различать команды Send и Stop доступными именами.
- Проверка: Live: видны отдельные варианты Send и Stop; клик на Send оставил подпись прежней. Вычисленный переход цветов и transform 125 мс; код использует общую кнопку Astryx. Отправка не проверена. Бандл: https://cdn.21st.dev/larsen66/astryx-chat-send-button/default/bundle.1794430851920-e77c0aca-ce77-4138-857c-efb957b37be6.html

## astryx-toggle-button

- Страница: https://21st.dev/@Astryxdesign/components/astryx-toggle-button
- Задача: Переключаемое действие
- Вывод: Отражать выбор через aria-pressed, не полагаясь только на цвет.
- Проверка: Live: клик Favorite установил pressed. Вычисленный переход фона, цвета и transform 175 мс; код использует toggle кнопку. Данные не сохранялись. Бандл: https://cdn.21st.dev/Astryxdesign/astryx-toggle-button/default/bundle.1783351895703.html

## social-button

- Страница: https://21st.dev/@boardui/components/social-button
- Задача: Вход через внешний сервис
- Вывод: Название провайдера должно быть доступно вместе со значком.
- Проверка: Live: hover проверен для Continue with Google; доступны также GitHub и Slack. Код задаёт transition фона, рамки, тени и цвета 150 мс. Вход не выполнялся. Бандл: https://cdn.21st.dev/boardui/social-button/default/bundle.1793993668078-275d9bca-d041-4db3-9c7e-68da295ae96f.html

## Непроверенный кандидат

- Coss Button: ссылка на опубликованный бандл не обнаружена на странице; исключён из партии.
