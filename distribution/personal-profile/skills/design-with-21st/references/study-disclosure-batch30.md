# Исследование disclosure-компонентов 21st: партия 30

Проверено 2 декабря 2026 года: шесть новых примеров. После действия отслеживались активные анимации и computed свойства примерно каждые 40 мс, кроме отдельно отмеченного случая.

## [accordion — @originui](https://21st.dev/@originui/components/accordion)

**Назначение:** Базовый FAQ.

**Урок:** Раскрывать ответы непосредственно под вопросами.

**Доказательство:** Клик Is it accessible? открыл region; height DIV 4.86→24.64px между 17 и 100ms. CSS accordion-down .2s ease-out; доступность отдельно не проверена. Бандл: https://cdn.21st.dev/bundled/487.html

**Движение подтверждено:** да.

## [accordion — @shadcn](https://21st.dev/@shadcn/components/accordion)

**Назначение:** Базовый аккордеон.

**Урок:** Связывать кнопку вопроса с region ответа.

**Доказательство:** Клик Is it accessible? открыл region; height DIV 4.86→24.64px между 17 и 100ms. CSS accordion-down .2s ease-out; доступность отдельно не проверена. Бандл: https://cdn.21st.dev/bundled/1530.html

**Движение подтверждено:** да.

## [accordion — @ibelick](https://21st.dev/@ibelick/components/accordion)

**Назначение:** Настройка компонентов.

**Урок:** Показывать разделы документации с раскрываемым содержимым.

**Доказательство:** Клик Getting Started раскрыл текст; height DIV 5.05→28.95px, opacity .10→.60 между 33 и 117ms. Код демо использует duration .2s easeInOut. Бандл: https://cdn.21st.dev/bundled/973.html

**Движение подтверждено:** да.

## [accordion — @micka_design](https://21st.dev/@micka_design/components/accordion)

**Назначение:** Демонстрация механики.

**Урок:** Объяснять поведение компонента внутри самого раскрытия.

**Доказательство:** Клик How does it animate? открыл region; один DIV height 86.73→107.67px и opacity .66→.98 между 38 и 71ms. Код раскрытия использует spring moderate; точные параметры не установлены. Бандл: https://cdn.21st.dev/larsen66/accordion/demos/default/bundle.1773165393889.html

**Движение подтверждено:** да.

## [tailwind-image-accordion — @uilayout.contact](https://21st.dev/@uilayout.contact/components/tailwind-image-accordion)

**Назначение:** Галерея команды.

**Урок:** Использовать изменение ширины для выбора карточки, проверяя доступность альтернативного управления.

**Доказательство:** Наведение на вторую карточку изменило ширину анимируемого элемента 354.52→610.56px между 17 и 117ms; снимок структуры остаётся без явного выбранного состояния. Параметры движения в коде не установлены. Бандл: https://cdn.21st.dev/uilayout.contact/tailwind-image-accordion/default/bundle.1787112761360-250eb916-8630-46c6-ac47-3e6351ca1338.html

**Движение подтверждено:** да.

## [registration-stepper — @ravikatiyar162](https://21st.dev/@ravikatiyar162/components/registration-stepper)

**Назначение:** Этапы регистрации с ожиданием.

**Урок:** Показывать цену, ожидание и последующее подтверждение отдельными этапами.

**Доказательство:** В предыдущем осмотре клик USD изменил фокус кнопки, но значения ETH в снимке не изменились; движение этого действия не измерено. Код панелей height/opacity .4s easeInOut и индикатора stroke 1s linear. Транзакция и таймер не запускались. Бандл: https://cdn.21st.dev/ravikatiyar162/registration-stepper/default/bundle.1760427047033.html

**Движение подтверждено:** нет.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
