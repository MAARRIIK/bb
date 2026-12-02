# Buttons: девятая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## smooth-button

- Страница: https://21st.dev/@educalvolpz/components/smooth-button
- Задача: Базовая кнопка с мягким нажатием
- Вывод: Короткое уменьшение масштаба помогает обозначить нажатие.
- Проверка: Live: при удержании scale=0,97, после отпускания восстановился; фон менялся при hover. Код: transition-transform 150 мс, active scale 0,97. Действие не проверено. Бандл: https://cdn.21st.dev/educlopez/smooth-button/default/bundle.1783499924773.html

## one-button

- Страница: https://21st.dev/@felipemenezes098/components/one-button
- Задача: Универсальная кнопка
- Вывод: Лёгкое изменение цвета на hover сообщает об интерактивности без сильного движения.
- Проверка: Live: hover изменил фон на вариант с alpha 0,9. Код: transition-colors; в проверенном демо не выявлен отдельный эффект нажатия. Действие не проверено. Бандл: https://cdn.21st.dev/larsen66/one-button/default/bundle.1780007091520.html

## hover-button-1

- Страница: https://21st.dev/@erikvalencia1/components/hover-button-1
- Задача: Декоративная кнопка со стрелкой
- Вывод: Смена подписи и стрелки может обозначать переход, но нужен семантический button.
- Проверка: Live: при hover первая подпись стала opacity 0 и сдвинулась на 48 px, второй слой получил opacity 1 и translate −4 px. Код: переходы 300 мс. В демо элемент — div без доступной роли кнопки; клавиатура не проверена. Бандл: https://cdn.21st.dev/erikvalencia1/hover-button-1/default/bundle.1757836563055.html

## origin-button

- Страница: https://21st.dev/@edwinvakayil/components/origin-button
- Задача: Кнопка с заливкой от точки указателя
- Вывод: Заполнение от точки входа подчёркивает местоположение взаимодействия.
- Проверка: Live: при hover масштаб слоя заливки приблизился к 1, при удержании кнопка scale 0,985. Код: круг позиционируется по указателю, whileTap scale 0,985; код содержит обработчики клавиатуры, но они не проверены. Бандл: https://cdn.21st.dev/lyanchouss/origin-button/default/bundle.1780693767860.html

## woven-glass-button

- Страница: https://21st.dev/@fadeichev2121/components/woven-glass-button
- Задача: Стеклянная кнопка с анимацией на canvas
- Вывод: При сложной графике сохранять отдельную доступную кнопку и блокировать повтор на время эффекта.
- Проверка: Live: после клика доступная кнопка Get started стала временно disabled. Код: отрисовка в canvas через requestAnimationFrame, цикл до 1400 мс, reduced motion имеет отдельный путь. Визуальный результат canvas не просмотрен. Бандл: https://cdn.21st.dev/fadeichev2121/woven-glass-button/default/bundle.1790030986440-b84fad20-68b8-4d30-9151-adc6e754cdc2.html

## like-button-burst

- Страница: https://21st.dev/@emiralbayrak038/components/like-button-burst
- Задача: Отметка нравится с числовым счётчиком
- Вывод: Состояние и счётчик должны меняться вместе с декоративным эффектом.
- Проверка: Live: после клика Like→Unlike, aria-pressed false→true, счётчик 358→359; при удержании масштаб составлял около 0,84. Код: компонент использует motion-анимацию и spring для реакций. Сам разлёт частиц визуально не просмотрен. Бандл: https://cdn.21st.dev/emiralbayrak038/like-button-burst/default/bundle.1795981883581-6f7a7a7e-6758-4d0f-8fff-f993f1d0fce3.html

## Непроверенный кандидат

- Rainbow Button: ссылка на опубликованный бандл не обнаружена на странице; исключён из партии.
