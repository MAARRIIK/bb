# Формы: двадцать вторая партия

Проверка 2 декабря 2026: шесть textarea-демо. У всех движение не подтверждено и verified_motion=false; одно поле отключено. Reduced motion не проверен.

## autosize-textarea-customize

- Каталог: https://21st.dev/@arihantcodes_1f7b8c4d/components/autosize-textarea-customize
- Назначение: Автоматически растущее поле Bio
- Вывод: Многострочный ввод должен расти без скрытия содержимого.
- Основание и ограничения: Демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/autosize-textarea-customize/default/bundle.1788462340073-51beba40-a5ff-4da1-b455-ed8f8ab52e0a.html: введены шесть строк. Код просмотрен, фактическое движение размеров не измерено; кандидат.

## textarea-with-error

- Каталог: https://21st.dev/@bundui/components/textarea-with-error
- Назначение: Поле с сообщением об ошибке
- Вывод: Сообщение об ошибке должно соответствовать текущему значению.
- Основание и ограничения: Демо https://cdn.21st.dev/bundui/textarea-with-error/default/bundle.1787256013036-9059a3e4-edcf-409c-952e-49169c275be4.html: после ввода более 10 символов alert остался; код задаёт aria-invalid и текст ошибки статически. Анимация не измерена; кандидат.

## textarea

- Каталог: https://21st.dev/@cnippet-dev/components/textarea
- Назначение: Отключённое многострочное поле
- Вывод: Отключённое состояние должно быть различимо и недоступно для редактирования.
- Основание и ограничения: Демо https://cdn.21st.dev/cnippet.dev/textarea/default/bundle.1785539105535-800057b8-a46a-42bf-b79c-a74a19c075e1.html показало disabled textbox; действия и движение недоступны. Кандидат.

## textarea-with-label

- Каталог: https://21st.dev/@cnippet-dev/components/textarea-with-label
- Назначение: Многострочное поле с подписью
- Вывод: Явно связанная подпись остаётся доступным именем поля.
- Основание и ограничения: Демо https://cdn.21st.dev/cnippet.dev/textarea-with-label/default/bundle.1785539676553-ad144ee2-3fc5-4be7-afbc-84f1a694399a.html: Message принял текст. Код wrapper transition-shadow, focus-visible ring 3px; измерение наблюдало уже конечное 3px во всех кадрах, поэтому движение не подтверждено. Кандидат.

## v-textarea-10

- Каталог: https://21st.dev/@cnippet-dev/components/v-textarea-10
- Назначение: Форма обращения в поддержку
- Вывод: Кнопку отправки активировать после выбора категории и достаточного текста.
- Основание и ограничения: Демо https://cdn.21st.dev/cnippet.dev/v-textarea-10/default/bundle.1786680504147-f7d02f71-1444-4bbc-b128-9fef749280f3.html: Bug Report и текст включили Submit Ticket; форма не отправлялась. Код просмотрен, движение не измерено; кандидат.

## v-textarea-6

- Каталог: https://21st.dev/@cnippet-dev/components/v-textarea-6
- Назначение: Поле Bio со счётчиком
- Вывод: Обновлять счётчик символов рядом с подписью поля.
- Основание и ограничения: Демо https://cdn.21st.dev/cnippet.dev/v-textarea-6/default/bundle.1785538534288-e6473583-e916-4f8d-a83f-d8a2b38f1bda.html: ввод Hello обновил счётчик до 5/280. Код просмотрен, движение не измерено; кандидат.

