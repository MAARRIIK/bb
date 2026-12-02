# Buttons: пятнадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## liquid-button

- Страница: https://21st.dev/@good-listener/components/liquid-button
- Задача: Кнопка с жидкой заливкой
- Вывод: Анимация фона может сопровождать наведение при сохранении контраста подписи.
- Проверка: Live: слои волн и пузырей меняли transform и opacity; кнопка реагировала на hover. Код: волна 5 с linear infinite, пузырьки 1,8 и 2,2 с, подъём заливки 700 мс. Действие не проверено. Бандл: https://cdn.21st.dev/zigzaggg07/liquid-button/default/bundle.1785755064283-c3aac6d6-935d-4e64-8ff3-8248d93d9552.html

## directional-text-button

- Страница: https://21st.dev/@ibrandify/components/directional-text-button
- Задача: Ссылка с направляющей стрелкой
- Вывод: Подпись и стрелка вместе обозначают переход.
- Проверка: Live: проверен hover ссылки Explore the project, доступное имя сохранилось. Код: переход transform/translate стрелок 300 мс; измеримое перемещение в выбранных узлах не подтверждено. Бандл: https://cdn.21st.dev/ibrandify/directional-text-button/default/bundle.1791668602528-169cecc1-3595-405f-836a-5a2da8b6942a.html

## primitive-button-group

- Страница: https://21st.dev/@isaiahbjork/components/primitive-button-group
- Задача: Группа вариантов
- Вывод: Группа подписанных кнопок помогает компактно разместить связанные действия.
- Проверка: Live: Day получил фокус после клика, рядом Week и Month. Код: transition-colors; вычисленная длительность 150 мс. Переключение данных не подтверждено. Бандл: https://cdn.21st.dev/isaiahbjork/primitive-button-group/default/bundle.1789680017775-19d5bf0e-eec6-42a2-98c7-5b39e7c4936c.html

## prime-button

- Страница: https://21st.dev/@iamsatish4564/components/prime-button
- Задача: Кнопка сохранения со статусами
- Вывод: Кнопка может объединять действие и состояние загрузки.
- Проверка: Live: hover изменил фон на вариант с alpha 0,9. Код: whileTap scale 0,98, spring stiffness 500 damping 30, предусмотрены loading и success; полный цикл не проверен. Бандл: https://cdn.21st.dev/larsen66/prime-button/default/bundle.1767632917239.html

## hud-button

- Страница: https://21st.dev/@isaiahbjork/components/hud-button
- Задача: Декоративная кнопка с буквенной анимацией
- Вывод: Выразительный эффект должен сохранять читаемую доступную подпись.
- Проверка: Live: при наведении измеренный слой изменил opacity и transform. Код: whileHover/whileTap и spring-анимации; снимок показывает имя как отдельные буквы. Действие не проверено. Бандл: https://cdn.21st.dev/isaiahbjork/hud-button/default/bundle.1748972492448.html

## morph-button

- Страница: https://21st.dev/@iamsatish4564/components/morph-button
- Задача: Кнопка с изменением состояния
- Вывод: Замена содержимого индикатором должна оставлять понятное состояние действия.
- Проверка: Live: после клика Send Message появилось дополнительное изображение; подпись оставалась прежней. Код: whileTap scale 0,98, loader появляется scale 0,8→1 с blur 10→0; полный цикл не проверен. Бандл: https://cdn.21st.dev/larsen66/morph-button/default/bundle.1767628408233.html

## Непроверенный кандидат

- Scroll Button: ссылка на опубликованный бандл не обнаружена на странице; исключён из партии.
