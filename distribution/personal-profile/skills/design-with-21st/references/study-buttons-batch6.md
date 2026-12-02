# Buttons: шестая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## corner-frame-animated-button-1

- Страница: https://21st.dev/@arunachalam/components/corner-frame-animated-button-1
- Задача: Кнопка с анимированной рамкой
- Вывод: Смена рамки и подложки подчёркивает наведение, сохраняя подпись.
- Проверка: Live: при hover opacity двух слоёв сменилась 1→0 и 0→1; при нажатии scale=0,98. Код: появление подложки 300 мс easeOut; действие демо только пишет в консоль. Бандл: https://cdn.21st.dev/arunachalam0606/corner-frame-animated-button-1/default/bundle.1760093314953.html

## animated-theme-toggle-button

- Страница: https://21st.dev/@arunachalam/components/animated-theme-toggle-button
- Задача: Переключение темы интерфейса
- Вывод: Смена значка и фона может сопровождать изменение темы.
- Проверка: Live: после клика фон кнопки сменился с белого на тёмный, значок изменил opacity и transform. Код: иконка появляется за 330 мс с scale 0,55→1 и поворотом ±25°; использует View Transition API. Весь переход визуально не просмотрен. Бандл: https://cdn.21st.dev/arunachalam0606/animated-theme-toggle-button/default/bundle.1759221316681.html

## three-d-button

- Страница: https://21st.dev/@bidyut10/components/three-d-button
- Задача: Объёмная кнопка действия
- Вывод: Изменения фона и тени дают обратную связь без смещения расположения.
- Проверка: Live: фон Continue при hover изменился с oklch(0.269 0 0) на oklch(0.371 0 0), при удержании потемнел. Код: фон и тень переходят за 200 мс; reduced motion отключает переход. Действие не проверено. Бандл: https://cdn.21st.dev/bidyut10/three-d-button/default/bundle.1790815947140-dc030303-9924-4a29-a0f8-45ccb1118279.html

## media-button

- Страница: https://21st.dev/@arunachalam/components/media-button
- Задача: Кнопка с медиа на наведении
- Вывод: Медиа можно проявлять под текстом, сохраняя затемняющую подложку.
- Проверка: Live: opacity видео при hover изменилась 0→1. Код: видео muted, loop, autoplay; opacity переход 300 мс. Воспроизведение кадров и загрузка видео не проверены. Бандл: https://cdn.21st.dev/arunachalam0606/media-button/default/bundle.1748691014232.html

## swipe-button

- Страница: https://21st.dev/@badtzx0/components/swipe-button
- Задача: Подтверждение перетаскиванием
- Вывод: Показывать прогресс жеста и подтверждённое состояние; проверить альтернативу для клавиатуры.
- Проверка: Live: ползунок переместился на 200 px, после отпускания получил имя Validated и disabled. Код: возврат/изменения 300 мс, подтверждение при остатке до конца менее 10 px, сброс через 2000 мс. Клавиатурный сценарий не проверен. Бандл: https://cdn.21st.dev/larsen66/swipe-button/default/bundle.1754503937948.html

## shimmer-button

- Страница: https://21st.dev/@chamaac/components/shimmer-button
- Задача: Кнопка с переливающимся текстом
- Вывод: Текущий блик может выделять главный призыв; оценить уместность постоянного движения.
- Проверка: Live: background-position текста изменился с −7,33% до −68,5% примерно за 350 мс. Код: 0→−200% за 1,2 с linear infinite. Действие кнопки не проверено. Бандл: https://cdn.21st.dev/chamaac/shimmer-button/default/bundle.1789819004817-c05f64d1-dd8c-4e08-a28f-ffb99446eec5.html

## Непроверенный кандидат

- Action Button: ссылка на опубликованный бандл не обнаружена на странице; исключён из партии.
