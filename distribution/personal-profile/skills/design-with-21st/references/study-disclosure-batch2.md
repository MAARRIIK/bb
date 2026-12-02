# Исследование disclosure-компонентов 21st: партия 2

Проверено 2 декабря 2026 года: шесть новых примеров. Каждый открыт в живом демо, выполнен клик или наведение; параметры движения взяты из опубликованного бандла, где их удалось связать с компонентом.

## [accordion](https://21st.dev/@alwkala/components/accordion)

**Назначение:** FAQ с одним раскрытым ответом.

**Урок:** При переключении раскрывать выбранную строку и сворачивать предыдущую, сохраняя чёткую связь заголовка и ответа.

**Доказательство:** Клик по How does it support right-to-left layouts? открыл второй ответ и закрыл первый. В CSS бандла высота меняется за .2s ease, значок поворачивается на 180° за .18s ease. Бандл: https://cdn.21st.dev/alwkala/accordion/default/bundle.1794433942231-6df236d4-e0bd-4024-b935-fda573e83766.html

## [accordion-card](https://21st.dev/@arihantcodes_1f7b8c4d/components/accordion-card)

**Назначение:** Раскрытие ответа в карточке FAQ.

**Урок:** Использовать заголовок-кнопку и именованную область ответа для компактных вопросов о тарифах.

**Доказательство:** Клик по Can I change plans later? открыл область ответа и изменил состояние кнопки на expanded. В CSS бандла accordion-down/up заданы .2s ease-out. Бандл: https://cdn.21st.dev/arihantcodes_1f7b8c4d/accordion-card/default/bundle.1790142884170-ebc41b0c-80e8-4918-9562-14721ec22c14.html

## [glass-stepper](https://21st.dev/@deepraj21/components/glass-stepper)

**Назначение:** Счётчик количества.

**Урок:** Прокрутка цифры помогает заметить изменение значения, но длинную анимацию стоит оценить в частом сценарии.

**Доказательство:** Клик Increase изменил Quantity с 2 на 3. Бандл прокручивает цифровую колонку через translateY за .7s с cubic-bezier(.22,1.25,.36,1). Бандл: https://cdn.21st.dev/deepraj21/glass-stepper/default/bundle.1792636194619-424fa1de-e6e4-47a4-ba36-587c5b62b1e6.html

## [stepper](https://21st.dev/@ebnsina/components/stepper)

**Назначение:** Последовательная форма с возвратом.

**Урок:** Отмечать завершённый этап и позволять вернуться к нему; переводить фокус на заголовок следующего содержимого.

**Доказательство:** Continue изменил Reader на completed, открыл Manuscript и перевёл фокус на заголовок. В CSS вертикальный соединитель анимируется transform за .45s; reduced motion отключает переходы линии и галочки. Бандл: https://cdn.21st.dev/ebnsina/stepper/default/bundle.1793460804491-f0c119e1-10d8-4611-b229-60b28b9d7be2.html

## [tanstack-charts-pointer-tooltip](https://21st.dev/@paceui/components/tanstack-charts-pointer-tooltip)

**Назначение:** Значение графика у ближайшей точки.

**Урок:** Для плотного графика показывать дату и величину рядом с ближайшей точкой под указателем.

**Доказательство:** Наведение на график открыло status с Feb 10, 2025 и Asset Close $135.35. В конфигурации графика spring stiffness 170, damping 18, mass 1; это параметры анимации графика, а не доказанная длительность самой подсказки. Бандл: https://cdn.21st.dev/paceui/tanstack-charts-pointer-tooltip/default/bundle.1795698346472-82fa2545-a1d5-462e-bf74-e5a8160d85ba.html

## [stepper](https://21st.dev/@cnippet-dev/components/stepper)

**Назначение:** Оформление заказа с ограниченной навигацией.

**Урок:** Показывать выполненные этапы и блокировать будущие, сохраняя кнопки Back и Continue.

**Доказательство:** Continue переключил Shipping на Payment, Shipping стал выполненным, Confirm остался disabled. В бандле присутствуют aria-current=step и состояния completed/active/inactive; конкретная анимация перехода не установлена. Бандл: https://cdn.21st.dev/cnippet-dev/stepper/default/bundle.1795665776846-da8e125a-4412-400a-89ef-5eb8c83e19ec.html

## Ограничения

Проверены указанные одиночные переходы и снимки структуры до и после; визуальная оценка движения по записи, быстрое переключение, клавиатура, screen reader и настройка reduced motion вручную не проверены. Упоминание reduced motion основано на коде. Лицензии, зависимости и доступность исходников для внедрения не проверены. Для stepper от cnippet-dev параметры анимации не установлены; у графика параметры относятся к графику, а не обязательно к tooltip.
