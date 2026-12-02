# Buttons: семнадцатая партия

Проверено 2 декабря 2026 года: живые реакции в headless Chrome через снимки состояний и вычисленные стили и код опубликованных HTML-бандлов. Визуальный просмотр кадров, клавиатура, совместимость и лицензия не проверены.

## kokonut-bell-button

- Страница: https://21st.dev/@kokonutd/components/kokonut-bell-button
- Задача: Подписка на уведомления
- Вывод: Состояние подписки и счётчик должны меняться вместе.
- Проверка: Live: Notify me→Subscribed, aria-pressed=true, счётчик 1 284→1 285. Код: переход цвета 200 мс; реальная подписка не проверена. Бандл: https://cdn.21st.dev/kokonutd/kokonut-bell-button/default/bundle.1792498054570-7872a15d-d38f-4e24-9d54-34508da4e87f.html

## leather-button

- Страница: https://21st.dev/@jatin-yadav05/components/leather-button
- Задача: Декоративная кнопка
- Вывод: Оформление не должно скрывать доступное состояние disabled.
- Проверка: Live: проверен hover Click Me, в демо есть Disabled Button. Код: transition-all 300 мс, hover translate-y −0,5 и disabled без transform. Действие не проверено. Бандл: https://cdn.21st.dev/jatin-yadav05/leather-button/default/bundle.1753286890558.html

## book-a-call-button

- Страница: https://21st.dev/@jatin-yadav05/components/book-a-call-button
- Задача: Призыв к записи на звонок
- Вывод: Иконка и подпись могут двигаться вместе, сохраняя читаемое название.
- Проверка: Live: проверен hover Book A Call. Код: сдвиг подписи 300 мс, смена иконки spring stiffness 300 damping 24. Визуальный переход и бронирование не проверены. Бандл: https://cdn.21st.dev/jatin-yadav05/book-a-call-button/default/bundle.1755791134947.html

## progress-button

- Страница: https://21st.dev/@joseestevez520/components/progress-button
- Задача: Действие с прогрессом
- Вывод: Показывать прогресс прямо рядом с действием.
- Проверка: Live: Export→Exporting 0%, затем 34%. Код: демо увеличивает прогресс на 9 каждые 250 мс, смена иконки 250 мс. Реальный экспорт не проверен. Бандл: https://cdn.21st.dev/joseestevez520/progress-button/default/bundle.1793440785717-d1c00dfe-ca91-4346-b92d-a12bd561aaa5.html

## kokonut-tear-button

- Страница: https://21st.dev/@kokonutd/components/kokonut-tear-button
- Задача: Подтверждение жестом
- Вывод: Жест подтверждения должен сопровождаться понятным названием и альтернативой ввода.
- Проверка: Live: перетаскивание локального демонстрационного stub сменило надпись на Workspace deleted. Код: opacity/translate 300 мс, reduced motion использует 180 мс; реальное удаление и клавиатура не проверены. Бандл: https://cdn.21st.dev/kokonutd/kokonut-tear-button/default/bundle.1792498141052-7d7dcac1-1cd0-4ca2-a500-fc4dd2e10b5c.html

## kokonut-undo-button

- Страница: https://21st.dev/@kokonutd/components/kokonut-undo-button
- Задача: Отмена архивации
- Вывод: Предлагать явную отмену и оставшееся время.
- Проверка: Live: Archive→Archived. Undo, 5 seconds left, доступен ⌘Z. Код: смена цифр 200 мс, reduced motion duration 0. Отмена и реальная архивация не проверены. Бандл: https://cdn.21st.dev/kokonutd/kokonut-undo-button/default/bundle.1792497967120-e85a622c-bd92-447d-b949-8b9969931aeb.html

## Непроверенные кандидаты

- Hold and Release, Magnetize и Particle Button: ссылки на опубликованные бандлы не обнаружены; исключены из партии.
