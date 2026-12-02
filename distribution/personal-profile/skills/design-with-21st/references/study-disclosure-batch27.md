# Исследование disclosure-компонентов 21st: партия 27

Проверено 2 декабря 2026 года: шесть новых примеров. После клика отслеживались активные анимации и computed height/opacity примерно каждые 40 мс.

## [faq-accordion-card — @cnippet-dev](https://21st.dev/@cnippet-dev/components/faq-accordion-card)

**Назначение:** Вопросы об оплате.

**Урок:** Держать связанные вопросы и действия рядом в компактной карточке.

**Доказательство:** Клик How does billing work? открыл region, первый ответ остался открыт; высота DIV 0px на 0ms → 74.72px на 167ms. CSS содержит transition height .2s ease-in-out. Бандл: https://cdn.21st.dev/cnippet.dev/faq-accordion-card/default/bundle.1787124571297-8ad07275-f9c0-44a4-9fdd-d166ef5a0418.html

**Движение подтверждено:** да.

## [motion-accordion — @motiondotdev](https://21st.dev/@motiondotdev/components/motion-accordion)

**Назначение:** FAQ о продукте.

**Урок:** Плавно раскрывать краткое пояснение под заголовком.

**Доказательство:** Клик What is Motion+? открыл ответ; opacity DIV .166→.837 между 31 и 198ms. Код задаёт duration .3s. Бандл: https://cdn.21st.dev/larsen66/motion-accordion/default/bundle.1787004234227-a0ea6b44-ce38-4d3f-9401-372b712b80ad.html

**Движение подтверждено:** да.

## [be-ui-bouncy-accordion — @starc007](https://21st.dev/@starc007/components/be-ui-bouncy-accordion)

**Назначение:** Карточки этапов запуска.

**Урок:** Сочетать название этапа и раскрываемые детали передачи работы.

**Доказательство:** Клик Release Brief открыл region; один DIV opacity .901→.997 между 34 и 117ms при одновременном скрытии другого. Код меняет height и opacity, при reduced motion duration 0; обычные spring-параметры не установлены. Бандл: https://cdn.21st.dev/larsen66/be-ui-bouncy-accordion/default/bundle.1782316083609.html

**Движение подтверждено:** да.

## [8bit-accordion — @theorcdev](https://21st.dev/@theorcdev/components/8bit-accordion)

**Назначение:** Игровой список разделов.

**Урок:** Раскрывать игровой журнал или инвентарь по названию.

**Доказательство:** Клик Quest Log установил expanded; высота DIV 12.64→74px между 17 и 67ms. CSS содержит duration-200, но точная связь с переходом не установлена. Бандл: https://cdn.21st.dev/larsen66/8bit-accordion/default/bundle.1779979261677.html

**Движение подтверждено:** да.

## [faq-chat-accordion — @anshuman008](https://21st.dev/@anshuman008/components/faq-chat-accordion)

**Назначение:** FAQ в форме чата.

**Урок:** Оформлять вопросы как сообщения, сохраняя раскрытие каждого ответа.

**Доказательство:** Клик Do I need a license to browse this website? открыл region; height DIV 8.28→51.77px, opacity .12→.76 между 30 и 230ms. Код height/opacity duration .4s. Бандл: https://cdn.21st.dev/bundled/1517.html

**Движение подтверждено:** да.

## [vertical-accordion — @TomIsLoading](https://21st.dev/@TomIsLoading/components/vertical-accordion)

**Назначение:** Вертикальные панели возможностей.

**Урок:** Показывать дополнительный текст выбранного раздела.

**Доказательство:** Клик Earn more показал абзац; один DIV height 280→64px между 42 и 125ms и opacity 0→.299 к 192ms. Код использует анимацию ширины/высоты и задержку появления текста .125s; точная длительность не установлена. Бандл: https://cdn.21st.dev/larsen66/vertical-accordion/default/bundle.1747857584662.html

**Движение подтверждено:** да.

## Ограничения

Проверено по одному сценарию; интервалы приблизительны и зависят от браузера. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
