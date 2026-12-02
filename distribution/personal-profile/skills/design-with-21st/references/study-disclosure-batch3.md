# Исследование disclosure-компонентов 21st: партия 3

Проверено 2 декабря 2026 года: шесть новых примеров. Каждый открыт в живом демо, выполнен клик и снято состояние; параметры движения взяты из опубликованного бандла.

## [accordion-ghost — @arihantcodes_1f7b8c4d](https://21st.dev/@arihantcodes_1f7b8c4d/components/accordion-ghost)

**Назначение:** Нумерованные инструкции.

**Урок:** Показывать короткие шаги как компактные раскрывающиеся строки с именованной областью.

**Доказательство:** Клик Install the package раскрыл соответствующую region и выставил expanded. В бандле accordion-down/up используют .2s ease-out. Бандл: https://cdn.21st.dev/arihantcodes_1f7b8c4d/accordion-ghost/default/bundle.1790054339004-77ef5132-6a96-4c18-9939-84efc047dbc8.html

## [accordion-generative — @arihantcodes_1f7b8c4d](https://21st.dev/@arihantcodes_1f7b8c4d/components/accordion-generative)

**Назначение:** Раскрывающийся генерируемый ответ.

**Урок:** Если текст поступает постепенно, заранее зарезервировать высоту полного ответа, чтобы не сдвигать последующие элементы.

**Доказательство:** Клик How is the effect built? раскрыл ответ и состояние Generating, предыдущий заголовок потерял expanded. В бандле анимация высоты accordion-down по умолчанию .2s ease-out; код также учитывает prefers-reduced-motion. Скорость появления символов не установлена. Бандл: https://cdn.21st.dev/arihantcodes_1f7b8c4d/accordion-generative/default/bundle.1790143659627-3695f96e-3271-4cb1-891c-af04838f3002.html

## [fz-accordion — @chrisdalbano](https://21st.dev/@chrisdalbano/components/fz-accordion)

**Назначение:** FAQ с отключённым пунктом.

**Урок:** У отключённого вопроса сохранять видимую подпись и нативное состояние disabled; активный ответ связывать с заголовком.

**Доказательство:** Клик What does Forza UI cost? раскрыл region; четвёртая кнопка присутствовала disabled. Бандл: раскрытие .26s, закрытие .18s; внутренний текст появляется .32s с задержкой .04s, исходно y=10 и blur=4px; значок вращается на 45°. Бандл: https://cdn.21st.dev/chrisdalbano/fz-accordion/default/bundle.1792644640908-123f8273-ac82-4e91-829d-7613e49e0c75.html

## [accordion — @boardui](https://21st.dev/@boardui/components/accordion)

**Назначение:** FAQ о тарифе и данных.

**Урок:** Вопросы об оплате можно держать в одном компактном блоке, открывая по одному ответу.

**Доказательство:** Клик Can I change plans later? изменил expanded с первого заголовка на второй; снимок также содержит абзацы закрытых ответов, поэтому доступность скрытия требует отдельной проверки. Код задаёт opacity/translate/blur transition .3s и отключает transition при reduced motion. Бандл: https://cdn.21st.dev/boardui/accordion/default/bundle.1794448754082-82604712-4a38-4359-8dbf-faafdc345eaa.html

## [stepper-01 — @shadcnspace](https://21st.dev/@shadcnspace/components/stepper-01)

**Назначение:** Настройка профиля по этапам.

**Урок:** Давать пользователю возврат и понятный сброс по окончании, проверяя соответствие контента индикатору.

**Доказательство:** Клик Next изменил кнопку на Reset и состояние маркера; доступный текст Profile Content после клика остался прежним. Код задаёт spring маркеру stiffness 300/damping 15 и появлению содержимого opacity/y за .2s. Бандл: https://cdn.21st.dev/shadcnspace/stepper-01/default/bundle.1789986786825-6fc7c015-c74b-4e1a-b38a-085d3cdd6380.html

## [stepper-02 — @shadcnspace](https://21st.dev/@shadcnspace/components/stepper-02)

**Назначение:** Настройка рабочего пространства.

**Урок:** Нумеровать этапы и оставлять Back/Continue; отдельно проверить синхронизацию маркера и содержимого.

**Доказательство:** После Continue Back стал доступен, но снимок сразу после клика всё ещё показывал User Details Configuration; итоговое содержимое после завершения анимации не проверено. Код задаёт opacity/y переход контента .2s, цветовые изменения маркера .3s. Бандл: https://cdn.21st.dev/shadcnspace/stepper-02/default/bundle.1789987557912-67a0cf5b-0ec1-470f-b979-82879a4f2aa8.html

## Ограничения

Снимки сделаны сразу после действий; длительность и визуальное качество движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Упоминание reduced motion основано на коде. Лицензии, зависимости и доступность исходников для внедрения не проверены.
