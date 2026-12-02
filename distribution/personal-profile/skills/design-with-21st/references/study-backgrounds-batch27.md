# 21st: backgrounds и text — партия 27

## 1. https://21st.dev/@dhileepkumargm/components/wave-text-canvas

**Назначение:** Волновая деформация текста на canvas

**Вывод:** Декоративная волна работает как короткий визуальный акцент; текстовая подпись важна для canvas.

**Проверка:** Демо https://cdn.21st.dev/dhileepkumargm/wave-text-canvas/default/bundle.1785277493150-8c8c3413-3075-4625-9261-7b69d141fcd4.html: data URL холста изменился по длине 83346→82606 за 700 мс. Код amplitude 30, frequency .03, speed .003, шаг 6 px и requestAnimationFrame; aria-label общий Animated wavy text.

**Движение подтверждено:** да

## 2. https://21st.dev/@dhxwhy/components/read-along-text

**Назначение:** Текст, синхронизированный с воспроизведением

**Вывод:** Прогресс, навигация по словам и доступный ползунок полезны для голосового ответа.

**Проверка:** Демо https://cdn.21st.dev/dhxwhy/read-along-text/default/bundle.1794138320659-e0bb08db-8b41-46da-97f9-d8cc66f6749d.html: data-time 0.01→0.71 за 700 мс; код вычисляет ширину прогресса от времени, transition кнопки 200 мс. Подсветка отдельного слова и звук не проверены.

**Движение подтверждено:** да

## 3. https://21st.dev/@dillionverma/components/animated-gradient-text

**Назначение:** Градиентный бейдж объявления

**Вывод:** Узкий цветной контур и текст выделяют короткое обновление.

**Проверка:** Демо https://cdn.21st.dev/bundled/1250.html: background-position 2.50%→25.00% за 600 мс; вычисленная CSS animation gradient длится 8 с.

**Движение подтверждено:** да

## 4. https://21st.dev/@dillionverma/components/animated-shiny-text

**Назначение:** Блик на тексте объявления

**Вывод:** Медленный блик может обозначить новость, сохраняя краткость сообщения.

**Проверка:** Демо https://cdn.21st.dev/bundled/897.html: background-position изменился с calc(−99.4% −99.4px) до calc(−15.26% −15.26px) за 600 мс; вычисленная shiny-text animation 8 с.

**Движение подтверждено:** да

## 5. https://21st.dev/@dillionverma/components/comic-text

**Назначение:** Комиксный заголовок с появлением

**Вывод:** Контур и полутон создают выразительный промо-акцент при редком использовании.

**Проверка:** Демо https://cdn.21st.dev/larsen66/comic-text/default/bundle.1752958701919.html: opacity 0.142→1 и transform к none за 600 мс. Код initial opacity 0 scale .8 rotate −2, duration .6 с, spring и easing [.175,.885,.32,1.275].

**Движение подтверждено:** да

## 6. https://21st.dev/@dillionverma/components/fade-text

**Назначение:** Появление текста с четырёх направлений

**Вывод:** Небольшой сдвиг на 10 px достаточно обозначает порядок появления строк.

**Проверка:** Демо https://cdn.21st.dev/bundled/1174.html: видны Fade Up/Right/Down/Left; выбранный первый элемент оставался opacity 1 после загрузки. Код initial opacity 0 и сдвиг 10 px, задержки .2/.4/.6/.8 с, spring по умолчанию; движение не измерено.

**Движение подтверждено:** нет

Лицензии и доступность вне описанного не проверены.
