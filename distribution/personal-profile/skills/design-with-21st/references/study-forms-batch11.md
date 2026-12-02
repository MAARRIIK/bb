# Формы: одиннадцатая партия

Проверка 2 декабря 2026: шесть демо загрузки с локальным тестовым файлом. У первых двух состояние связано с кодом анимации; четыре остальных кандидаты. Плавность глазами и reduced motion не проверялись.

## gradient-file-upload

- Каталог: https://21st.dev/@adrielzimbril/components/gradient-file-upload
- Назначение: Загрузка файла с состоянием прогресса
- Вывод: Отображать имя и фазу загрузки, а переход между сообщениями делать коротким.
- Основание и ограничения: Демо https://cdn.21st.dev/adrielzimbril/gradient-file-upload/default/bundle.1790678244426-f90f38e4-cb37-43ac-a3d7-db0e923bb8af.html: локальный текстовый файл вызвал Upload in progress. Код строки статуса: opacity 0→1, y 6→0, выход y −6 за .18с easeOut. Snapshot зафиксировал фазу, но не промежуточную анимацию; reduced motion не проверен.

## animated-file-upload

- Каталог: https://21st.dev/@educalvolpz/components/animated-file-upload
- Назначение: Зона загрузки со списком файлов
- Вывод: Появление и удаление строки файла можно анимировать, сохраняя имя, размер и отдельную кнопку удаления.
- Основание и ограничения: Демо https://cdn.21st.dev/educlopez/animated-file-upload/default/bundle.1783469222411.html: тестовый файл показан в Selected files. Код строки initial opacity 0 x −16 scale .95, animate opacity 1 x 0 scale 1, spring duration .25 bounce .1; выход x 24 scale .95 .15с; reduced motion duration 0. Плавность глазами и reduced motion в runtime не проверены.

## file-upload

- Каталог: https://21st.dev/@arunjdass/components/file-upload
- Назначение: Выбор нескольких файлов
- Вывод: После выбора показать имена, размеры и удаление, чтобы пользователь мог проверить вложения.
- Основание и ограничения: Демо https://cdn.21st.dev/arunjdass/file-upload/default/bundle.1781744239687.html: локальный тестовый файл появился в Selected Files с размером и Remove file. Код списка просмотрен, параметры анимации добавления не установлены; кандидат.

## file-upload-button

- Каталог: https://21st.dev/@bankkroll/components/file-upload-button
- Назначение: Компактное прикрепление файла с проверкой типа
- Вывод: При отклонении вложения показать причину рядом с действием.
- Основание и ограничения: Демо https://cdn.21st.dev/bankkroll/file-upload-button/default/bundle.1751640178522.html: локальный текстовый файл вызвал File type not allowed. Код проверки типа прочитан, параметры анимации ошибки не установлены; кандидат.

## file-upload

- Каталог: https://21st.dev/@clevision/components/file-upload
- Назначение: Форма создания студии с вложением
- Вывод: Поле вложения должно отражать выбранный файл до отправки.
- Основание и ограничения: Демо https://cdn.21st.dev/clevision/file-upload/default/bundle.1793866618029-59565b74-e382-4d41-8c0c-1dbef17c34f3.html: после выбора тестового файла snapshot не изменился. Код формы прочитан, состояние и анимация не подтверждены; кандидат.

## file-upload-1

- Каталог: https://21st.dev/@anubra266/components/file-upload-1
- Назначение: Загрузка изображения
- Вывод: Проверить приём поддерживаемого типа файла и обратную связь выбора.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/file-upload-1/default/bundle.1756339006637.html: попытка выбрать текстовый файл не изменила snapshot; демо предназначено для изображения. Код прочитан, анимация и корректный тип не проверены; кандидат.

