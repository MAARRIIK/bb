# Исследование disclosure-компонентов 21st: партия 11

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла.

## [accordion — @wensity](https://21st.dev/@wensity/components/accordion)

**Назначение:** FAQ с одним ответом.

**Урок:** Для последовательного чтения выделять текущий раскрытый вопрос.

**Доказательство:** Клик Can I use this in commercial projects? открыл region. В CSS закрытие содержит duration 200ms; reduced motion отключает transition. Бандл: https://cdn.21st.dev/wensity/accordion/default/bundle.1790294931419-64d4a560-d678-4c30-a757-0a1ef991aeff.html

## [ai-chain-of-thought-reasoning-accordion — @themeocean](https://21st.dev/@themeocean/components/ai-chain-of-thought-reasoning-accordion)

**Назначение:** Индикатор промежуточных шагов ответа.

**Урок:** Показывать состояние работы и число доступных шагов, пока ответ формируется.

**Доказательство:** Клик Start показал status Thinking, раскрытый пункт 1 step и первый элемент списка. Код: шаги появляются opacity/y за .35s easeOut, финальный абзац за .5s; завершение сценария не проверено. Бандл: https://cdn.21st.dev/themeocean/ai-chain-of-thought-reasoning-accordion/default/bundle.1794376926905-04061ce0-6393-4e5b-922e-385cdf4992c9.html

## [scroll-faqaccordion — @ruixen.ui](https://21st.dev/@ruixen.ui/components/scroll-faqaccordion)

**Назначение:** FAQ с раскрываемым ответом.

**Урок:** Связывать вопрос и текст, оставляя соседние вопросы видимыми.

**Доказательство:** Клик What is Ruixen UI? открыл region. Код анимирует height/opacity между 0 и auto/1 за .4s. Бандл: https://cdn.21st.dev/ruixen.ui/scroll-faqaccordion/default/bundle.1758914265682.html

## [faq-liquid-accordion — @vovalopuh13](https://21st.dev/@vovalopuh13/components/faq-liquid-accordion)

**Назначение:** Поиск по раскрываемым вопросам.

**Урок:** Сочетать поиск, число найденных вопросов и раскрытие нужного ответа.

**Доказательство:** Клик How do I move my projects to a new account? открыл region; поиск не проверялся. Код: высота spring stiffness 260/damping 20, выход .22s; reduced motion ветка .01s, декоративное раскрытие clip-path .8s. Бандл: https://cdn.21st.dev/vovalopuh13/faq-liquid-accordion/default/bundle.1794563488264-2c2613fd-e2d2-4a1b-8432-02338870726f.html

## [shadcn-accordion — @shadcnspace](https://21st.dev/@shadcnspace/components/shadcn-accordion)

**Назначение:** Раскрываемые группы рабочего пространства.

**Урок:** Дополнять названия разделов краткими пояснениями и иконками.

**Доказательство:** Клик Documents открыл region; снимок также показал раскрытую кнопку disabled, это требует отдельной проверки. Код accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/shadcnspace/shadcn-accordion/default/bundle.1772202660921.html

## [interactive-accordion — @jatin-yadav05](https://21st.dev/@jatin-yadav05/components/interactive-accordion)

**Назначение:** Раскрытие описания услуги.

**Урок:** Для списка услуг показывать краткое содержание выбранного пункта.

**Доказательство:** Клик 01 Design показал описание услуги. Код: высота spring stiffness 300/damping 30, opacity .2s с задержкой .1s, выход opacity .1s; текст сдвигается spring 300/25. Бандл: https://cdn.21st.dev/jatin-yadav05/interactive-accordion/default/bundle.1765212751016.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
