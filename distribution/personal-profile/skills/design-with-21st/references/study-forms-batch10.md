# Формы: десятая партия

Проверка 2 декабря 2026: у двух подтверждены изменение состояния и код анимации. Четыре остальных кандидаты; три демо показали только оболочку. Плавность и reduced motion не проверены.

## components/password-input

- Каталог: https://21st.dev/@kokonutd/components/password-input
- Назначение: Поле пароля с оценкой сложности
- Вывод: Индикатор сложности дополнять текстом и перечнем выполненных требований.
- Основание и ограничения: Демо https://cdn.21st.dev/bundled/1504.html: тестовый ввод показал Strength: Strong, кнопка Show password переключена в Hide. Код полосы: width меняется по оценке, transition-all duration 300мс. Плавность глазами и reduced motion не проверены.

## components/tumbler-password

- Каталог: https://21st.dev/@aashirzayd/components/tumbler-password
- Назначение: Пароль с метафорой замка
- Вывод: Сложную визуальную обратную связь сопровождать текстовым числом выполненных правил.
- Основание и ограничения: Демо https://cdn.21st.dev/aashirzayd/tumbler-password/default/bundle.1795101397451-5e6b8697-13e6-4e47-b6ed-5bf4d41f0fb4.html: тестовый ввод изменил Locked 0/5 на 4/5, Show password→Hide. Код иконки видимости: stroke-dashoffset 23↔0 за 260мс ease. Плавность и reduced motion не проверены.

## components/password-input

- Каталог: https://21st.dev/@vamsiy78/components/password-input
- Назначение: Поле пароля рабочего пространства
- Вывод: Кнопка видимости должна объявлять действие и состояние.
- Основание и ограничения: Демо https://cdn.21st.dev/vamsiy78/password-input/default/bundle.1795585205193-c5101dc5-ec4d-444f-9f6c-d89f57b8ffb5.html: Show password→Hide password и pressed. Код просмотрен, параметры анимации смены иконки не установлены; кандидат.

## components/password-input

- Каталог: https://21st.dev/@uilayout.contact/components/password-input
- Назначение: Поле пароля
- Вывод: Перед использованием убедиться, что опубликованное демо рендерит сам элемент.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/password-input/default/bundle.1749987583972.html показало только combobox PasswordInput; элемент и анимация не проверены. Кандидат.

## components/password-input-1

- Каталог: https://21st.dev/@uilayout.contact/components/password-input-1
- Назначение: Вариант поля пароля
- Вывод: Проверить работоспособность конкретного опубликованного демо до адаптации.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/password-input-1/default/bundle.1749987683266.html показало только combobox PasswordInput; элемент и анимация не проверены. Кандидат.

## components/password-input-2

- Каталог: https://21st.dev/@uilayout.contact/components/password-input-2
- Назначение: Вариант поля пароля
- Вывод: Проверить работоспособность конкретного опубликованного демо до адаптации.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/password-input-2/default/bundle.1749987752258.html показало только combobox PasswordInput; элемент и анимация не проверены. Кандидат.

