# Buttons: пятая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## add-to-cart-button

- Страница: https://21st.dev/@bidyut10/components/add-to-cart-button
- Задача: Подтверждение добавления в корзину
- Вывод: Статус рядом с действием помогает сообщить об ожидании и успехе, сохраняя ширину.
- Проверка: Live: idle→loading (aria-busy)→added, кнопка в процессе недоступна; ширина 176 px. Код: loadingMs 1200 мс, resetMs 1600 мс, переход цвета 300 мс. Реальная корзина не проверена. Бандл: https://cdn.21st.dev/bidyut10/add-to-cart-button/default/bundle.1790812450858-2b79b1d4-d070-48c1-8783-0cfd82f02cc9.html

## sheen-pill-button

- Страница: https://21st.dev/@bidyut10/components/sheen-pill-button
- Задача: Декоративная акцентная кнопка
- Вывод: Перемена блика может дать мягкую обратную связь при наведении.
- Проверка: Live: при наведении opacity двух слоёв изменились 1→0,8 и 0,8→1. Код: световая полоса и подпись переходят за 250 мс; reduced motion отключает переход. Действие не проверено. Бандл: https://cdn.21st.dev/bidyut10/sheen-pill-button/default/bundle.1790813756898-a8e92218-7df8-416f-ae79-1fceb1a4aee6.html

## glowing-button

- Страница: https://21st.dev/@badtzx0/components/glowing-button
- Задача: Подсветка акцентной кнопки
- Вывод: Короткое движение светового элемента обозначает наведение.
- Проверка: Live: у ::before translate изменился с none на 100% при наведении. Код: псевдоэлемент шириной 5 px сдвигается за 200 мс. Действие не подключено в проверенном демо. Бандл: https://cdn.21st.dev/badtzx0/glowing-button/default/bundle.1748272248162.html

## gulp-delete-button

- Страница: https://21st.dev/@codeandchill/components/gulp-delete-button
- Задача: Анимированное удаление
- Вывод: Демонстрировать занятость и называть удаляемый объект во время операции.
- Проверка: Live: после клика aria-busy=true, статус Deleting IMG_0231.jpg…, у букв запустилась gp-fly. Код: полёт 480 мс с задержкой 380 мс + 100 мс на букву. Завершение операции не наблюдалось; реального удаления не проверяли. Бандл: https://cdn.21st.dev/codeandchill/gulp-delete-button/default/bundle.1795716200773-b41b0f27-2eb6-41b8-a7bd-eb416dd5b7e4.html

## liquid-glass-button

- Страница: https://21st.dev/@aakashmehra/components/liquid-glass-button
- Задача: Перемещаемая стеклянная кнопка
- Вывод: Сдвиг и возвращение кнопки требуют ясного управления и видимого фокуса.
- Проверка: Live: при нажатии scale=0,97, после отпускания восстановился. Код: whileDrag scale 1,06, возврат к началу spring stiffness 260 damping 22; предусмотрен reduced motion. Перетаскивание и возврат не проверены. Бандл: https://cdn.21st.dev/aakashmehra/liquid-glass-button/default/bundle.1793629426347-3ce8a1bf-b73d-4e07-9d36-a743f90e8e01.html

## family-button

- Страница: https://21st.dev/@cult-ui/components/family-button
- Задача: Раскрывающаяся группа действий
- Вывод: Группу вторичных действий можно скрыть до нажатия; главной кнопке нужно доступное имя.
- Проверка: Live: нажатие сменило состояние на expanded и показало Apple и Spotify; значок менял opacity и transform. Код: смена значка 200 мс с поворотом и масштабом. В снимке у главной кнопки нет имени; выбор действия не проверен. Бандл: https://cdn.21st.dev/larsen66/family-button/default/bundle.1750441535473.html

## Непроверенные кандидаты

- Plastic Button: в headless-сессии не появилась доступная кнопка демо; исключён из партии.
- Floating Button: ссылка на опубликованный бандл не обнаружена на странице; исключён из партии.
