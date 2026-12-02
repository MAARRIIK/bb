# Buttons: третья партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## iso-button

- Страница: https://21st.dev/@abhishek-mallick/components/iso-button
- Задача: Кнопка с ощущением глубины
- Вывод: Слои и короткое смещение помогают показать нажатие без сложной анимации.
- Проверка: Live: при наведении изменился цвет поверхности, при удержании слой глубины скрылся (opacity 1→0), после отпускания вернулся. Код: глубина по умолчанию 4 px, переход смещения и цвета 150 мс, reduced motion выключает переход. Бандл: https://cdn.21st.dev/abhishek-mallick/iso-button/default/bundle.1792579385153-f07f735b-d6af-483d-a3bf-72a84755f222.html

## book-a-call-button

- Страница: https://21st.dev/@abushaidislam7/components/book-a-call-button
- Задача: Призыв к записи на звонок
- Вывод: Постепенное раскрытие текста добавляет выразительности, но требует сохранять понятную подпись.
- Проверка: Live: hover сменил BOOK A CALL на YOU и Let’s talk!; при нажатии вычисленный scale был 0,975. Код: задержка стадии 480 мс, появление слов 300 мс с задержками 220 мс + 60 мс на слово. Переход на запись не проверен. Бандл: https://cdn.21st.dev/abushaidislam7/book-a-call-button/default/bundle.1794727513683-94991832-cf67-4494-95b7-cf3baab76335.html

## chevron-button

- Страница: https://21st.dev/@abushaidislam7/components/chevron-button
- Задача: Раскрывающаяся акцентная кнопка
- Вывод: Расширение внутренней подложки и последовательное появление стрелок показывают смену состояния.
- Проверка: Live: после клика aria-pressed false→true, подложка расширилась с 62 до 204 px, стрелки стали видимы; при удержании scale 0,985. Код: press 120 мс, появление стрелок 140 мс с задержкой до 120 мс; reduced motion предусмотрен. Бандл: https://cdn.21st.dev/abushaidislam7/chevron-button/default/bundle.1795715856377-2497f433-ca9c-47c1-a80f-75985fa4022e.html

## chrome-keycap-button

- Страница: https://21st.dev/@abushaidislam7/components/chrome-keycap-button
- Задача: Кнопка в виде клавиши
- Вывод: Сдвиг поверхности и изменение блика дают ощутимую обратную связь.
- Проверка: Live: при удержании aria-pressed true и поверхность имела scale 0,986 и y 2,5 px; после отпускания состояние false. Код: при наведении блик opacity 0,45→1 за 250 мс; reduced motion предусмотрен. Звук и клавиатура не проверены. Бандл: https://cdn.21st.dev/abushaidislam7/chrome-keycap-button/default/bundle.1795441807783-8b27ff2d-6e4f-4663-8d74-23e27099434e.html

## icon-button

- Страница: https://21st.dev/@amankaushik481/components/icon-button
- Задача: Компактные действия с пиктограммой
- Вывод: Цвет наведения и доступная подпись позволяют использовать компактную кнопку в панели инструментов.
- Проверка: Live: фон Edit изменился с oklch(0.205 0.013 268) на oklch(0.29 0.014 268) при наведении; у кнопки aria-label Edit. Код: переход цвета и других свойств 140 мс, active translate-y 0,5 px. Значимое действие не подключено в демо. Бандл: https://cdn.21st.dev/amankaushik481/icon-button/default/bundle.1794528483051-346edff8-66ff-4376-b083-7e3080569709.html

## morphing-arrow-button

- Страница: https://21st.dev/@arunachalam/components/morphing-arrow-button
- Задача: Навигация стрелками
- Вывод: Расширение вокруг стрелки подчёркивает направление, но кнопке нужна доступная подпись.
- Проверка: Live: при наведении ширина кнопки выросла с 64 до 120 px, линия с 0 до 48 px, стрелка сдвинулась; в снимке кнопки нет имени. Код: 300 мс easeInOut. Клавиатурный фокус и действие не проверены. Бандл: https://cdn.21st.dev/arunachalam0606/morphing-arrow-button/default/bundle.1750674951621.html
