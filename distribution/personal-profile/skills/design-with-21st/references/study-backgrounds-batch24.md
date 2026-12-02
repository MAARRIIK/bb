# 21st: backgrounds и text — партия 24

## 1. https://21st.dev/@cnippet-dev/components/scroll-swap-text

**Назначение:** Текстовые строки в прокручиваемом списке

**Вывод:** Повтор строки с вертикальным смещением подчёркивает прохождение содержимого.

**Проверка:** Демо https://cdn.21st.dev/cnippet.dev/scroll-swap-text/default/bundle.1784704289200-d5a03141-e179-4174-a11c-abf94b005134.html: после прокрутки контейнера top первого слоя 0→−21.2 px. Код scroll offset [0 0,0 1], spring damping 30 stiffness 200, top 0→−100%; копии aria-hidden.

**Движение подтверждено:** да

## 2. https://21st.dev/@cnippet-dev/components/scroll-velocity-text

**Назначение:** Горизонтальная строка технологий

**Вывод:** Медленная лента подходит для второстепенной декоративной полосы.

**Проверка:** Демо https://cdn.21st.dev/larsen66/scroll-velocity-text/default/bundle.1783960760991.html: transform X −1.18→−28.72 px за 700 мс. Код baseVelocity 3, spring damping 50 stiffness 400, scroll factor ограничен 5; reduced motion убирает усиление, но базовое движение остаётся. Реакция на прокрутку отдельно не измерена.

**Движение подтверждено:** да

## 3. https://21st.dev/@daiwiikharihar/components/glitch-text-animation

**Назначение:** Наведение на ключевое слово

**Вывод:** Текстовый glitch пригоден для коротких экспериментальных акцентов; частое применение затрудняет чтение.

**Проверка:** Демо https://cdn.21st.dev/daiwiikharihar/glitch-text-animation/default/bundle.1785647310417-32eb46b8-cb81-477a-8531-b4a2d1ce8e8d.html: REACT при наведении сменился случайными символами R.1@#%. Код интервал 25 мс и 12 шагов, дополнительные цветные слои .25/.3 с и основной .2 с повторяются при hover.

**Движение подтверждено:** да

## 4. https://21st.dev/@daiwiikharihar/components/text-reveal

**Назначение:** Побуквенное появление заголовка

**Вывод:** Blur и небольшой сдвиг создают направленное появление, а повтор позволяет изучить эффект.

**Проверка:** Демо https://cdn.21st.dev/daiwiikharihar17147/text-reveal/default/bundle.1770138202558.html: после Replay opacity первой буквы 0→1, blur 12→0 px. Код duration 1 с cubic-bezier(.16,1,.3,1), задержка 40 мс на букву; reduced motion отключает анимацию символов.

**Движение подтверждено:** да

## 5. https://21st.dev/@danielpetho/components/scroll-and-swap-text

**Назначение:** Смена слоёв цитаты при прокрутке

**Вывод:** Разные интервалы прокрутки помогают выстроить последовательность коротких строк.

**Проверка:** Демо https://cdn.21st.dev/bundled/1314.html: после прокрутки внутреннего контейнера top слоя −48→0 px. Код top 0→−100% и 100→0%; интервалы строк [0 0.15,0 0.35], [0 0.25,0 0.45], [0 0.35,0 0.55].

**Движение подтверждено:** да

## 6. https://21st.dev/@ddoemonn/components/streaming-text

**Назначение:** Потоковый ответ AI с пропуском и повтором

**Вывод:** Стабильная высота и доступный статус уменьшают скачок разметки во время генерации.

**Проверка:** Демо https://cdn.21st.dev/ddoemonn/streaming-text/default/bundle.1785479715936-297fb2cf-6c0d-42cc-b193-f407ead26109.html: за 700 мс текст T вырос до The invoice failed because. Код tokensPerSecond 9, четыре символа на токен, ограничение кадра 64 мс; reduced motion завершает текст сразу, кнопки skip/replay не нажимались.

**Движение подтверждено:** да

Лицензии и доступность вне описанного не проверены.
