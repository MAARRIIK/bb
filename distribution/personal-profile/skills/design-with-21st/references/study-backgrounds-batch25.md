# 21st: backgrounds и text — партия 25

## 1. https://21st.dev/@ddoemonn/components/text-reveal

**Назначение:** Последовательное появление текста

**Вывод:** Короткий stagger с ограничением общей длительности подходит для коротких сообщений.

**Проверка:** Демо https://cdn.21st.dev/ddoemonn/text-reveal/default/bundle.1785481023756-e6c469f4-58e5-4499-9ab9-e866e896f589.html: после Reveal opacity первого слова 0→1, blur 8→0 px. Код duration .6 с, stagger .055 с, максимум 1.6 с, ease [.23,1,.32,1]; reduced motion duration 0.

**Движение подтверждено:** да

## 2. https://21st.dev/@deltacomponents/components/scramble-text

**Назначение:** Анимированное раскрытие строки

**Вывод:** Неподвижный текст для экранного диктора сохраняет смысл, пока декоративные символы меняются.

**Проверка:** Демо https://cdn.21st.dev/larsen66/scramble-text/default/bundle.1756874184389.html: за 500 мс видимая строка выросла от пустой до Welcome. Код speed 80 делится на 100, tick 2, step 1, scramble 2; конкретные промежуточные случайные символы не измерены.

**Движение подтверждено:** да

## 3. https://21st.dev/@designali-in/components/animated-text

**Назначение:** Пульсирующий вес шрифта

**Вывод:** Анимация оси variable font даёт волнообразное изменение без перемещения строки.

**Проверка:** Демо https://cdn.21st.dev/designali-in/animated-text/default/bundle.1755485412954.html: font-variation-settings wght 836.9→599.1 за 600 мс. Код 0→840, 1.5 с alternate infinite, cubic-bezier(.37,0,.63,1), задержка по .25 с на позицию.

**Движение подтверждено:** да

## 4. https://21st.dev/@designali-in/components/particle-text-effect

**Назначение:** Формирование текста частицами

**Вывод:** Частицы годятся как редкий декоративный эффект; текст скрыт из визуальной структуры canvas и требует доступной подписи.

**Проверка:** Демо https://cdn.21st.dev/designali-in/particle-text-effect/default/bundle.1755269651207.html: выбранная частица за 700 мс opacity 1→0.315 и transform изменился. Код random duration до 10 с, delay до 1 с, blink 1 с, fade-in .3 с; каждый пиксель текста создаёт отдельный элемент, производительность не измерена.

**Движение подтверждено:** да

## 5. https://21st.dev/@designali-in/components/rainbow-text-effect

**Назначение:** Статичный многослойный цветной заголовок

**Вывод:** Слои text-shadow создают глубину без анимации, но требуют аккуратного масштаба.

**Проверка:** Демо https://cdn.21st.dev/designali-in/rainbow-text-effect/default/bundle.1755580966881.html: отображаются cool и designs. Код задаёт последовательные цветные text-shadow и мобильный градиент при ширине до 400 px; анимации в компоненте не обнаружено, мобильный вид не проверен.

**Движение подтверждено:** нет

## 6. https://21st.dev/@designali-in/components/text-aimation

**Назначение:** Пульсирующий слоистый заголовок

**Вывод:** Смещение полупрозрачных теней даёт эффект глубины в короткой фразе.

**Проверка:** Демо https://cdn.21st.dev/designali-in/text-aimation/default/bundle.1757591386494.html: за 600 мс opacity 0.717→0.999 и translate −6.05→−8.43 px. Код layerize 1200 мс, задержка 200 мс, alternate infinite, cubic-bezier(.4,0,.2,1).

**Движение подтверждено:** да

Лицензии и доступность вне описанного не проверены.
