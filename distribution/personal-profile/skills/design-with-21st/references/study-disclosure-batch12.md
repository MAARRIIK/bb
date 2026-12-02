# Исследование disclosure-компонентов 21st: партия 12

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла.

## [accordion-active-bg — @uiable](https://21st.dev/@uiable/components/accordion-active-bg)

**Назначение:** FAQ с выделением активного ответа.

**Урок:** Визуально отличать текущий вопрос, сохраняя краткий список.

**Доказательство:** Клик How long does shipping take? открыл region. CSS определяет accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/uiable/accordion-active-bg/default/bundle.1790055708558-d490b0ff-5285-4955-a909-be0741334f8e.html

## [accordion-multiple — @uiable](https://21st.dev/@uiable/components/accordion-multiple)

**Назначение:** Несколько открытых ответов.

**Урок:** Разрешать независимое раскрытие, когда читателю нужно сопоставлять ответы.

**Доказательство:** Клик Accordion Item #2 открыл второй пункт, первый остался expanded. В бандле присутствует duration-200, но связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/uiable/accordion-multiple/default/bundle.1790056458129-72c3b898-0275-4b24-99f5-bd659d5dafed.html

## [multi-accordion — @uilayout.contact](https://21st.dev/@uilayout.contact/components/multi-accordion)

**Назначение:** Независимые вопросы о компонентах.

**Урок:** Разрешать несколько открытых статей и отдельно проверить управление с клавиатуры.

**Доказательство:** Клик What is a UI component? открыл статью, соседняя осталась открытой; триггер в снимке generic cursor pointer. Код: height spring duration .3s bounce 0, clip-path spring .4s bounce 0. Бандл: https://cdn.21st.dev/uilayout.contact/multi-accordion/default/bundle.1756306752599.html

## [accordion-01-1 — @designali-in](https://21st.dev/@designali-in/components/accordion-01-1)

**Назначение:** Нумерованные разделы портфолио.

**Урок:** Использовать крупный номер и короткий заголовок для последовательного просмотра разделов.

**Доказательство:** Клик Who am I? открыл region с описанием. CSS определяет accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/designali-in/accordion-01-1/default/bundle.1760032297723.html

## [accordion-02-1 — @designali-in](https://21st.dev/@designali-in/components/accordion-02-1)

**Назначение:** Разделы портфолио с пиктограммами.

**Урок:** В компактном оглавлении сочетать заголовок и пиктограмму с подробным текстом.

**Доказательство:** Клик Who am I? открыл region с описанием. CSS определяет accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/designali-in/accordion-02-1/default/bundle.1760032486546.html

## [accordion-03 — @designali-in](https://21st.dev/@designali-in/components/accordion-03)

**Назначение:** Раскрывающаяся карточка портфолио.

**Урок:** Размещать дополнительное действие рядом с подробностями выбранного раздела.

**Доказательство:** Клик Who am I? открыл region с абзацем, изображением и кнопкой View More. В бандле присутствует duration-200, но связь с раскрытием точно не установлена. Бандл: https://cdn.21st.dev/designali-in/accordion-03/default/bundle.1788796066721-1d9e06cc-6315-41c7-84c0-7db19a9643bf.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
