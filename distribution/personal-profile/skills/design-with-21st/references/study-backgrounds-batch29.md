# 21st: backgrounds и text — партия 29

## 1. https://21st.dev/@ElevenLabs-crawled/components/shimmering-text

**Назначение:** Индикатор обработки запроса

**Вывод:** Мягкий градиент на коротком статусе сообщает о работе без отдельного спиннера.

**Проверка:** Демо https://cdn.21st.dev/larsen66/shimmering-text/default/bundle.1760005421542.html: background-position 99.05%→64.05% за 700 мс. Код shimmer 2 с linear, repeatDelay .5 с, opacity .3 с; текст статуса сменяется каждые 3 с.

**Движение подтверждено:** да

## 2. https://21st.dev/@erikvalencia1/components/hover-text-glow

**Назначение:** Подсветка контура текста под курсором

**Вывод:** Локальная SVG-маска создаёт акцент при взаимодействии с крупным словом.

**Проверка:** Демо https://cdn.21st.dev/erikvalencia1/hover-text-glow/default/bundle.1759612918455.html: opacity слоя при hover 0.5→1. Код opacity transition .3 с, движение радиального градиента .3 с easeOut, начальная прорисовка контура 3 с; путь курсора не измерен.

**Движение подтверждено:** да

## 3. https://21st.dev/@erikvalencia1/components/morphing-text

**Назначение:** Смена коротких слов печатью

**Вывод:** Последовательное стирание и набор удобно для коротких маркетинговых определений.

**Проверка:** Демо https://cdn.21st.dev/erikvalencia1/morphing-text/default/bundle.1759611515331.html: пустое состояние сменилось stunning за 1 с. Код 20 шагов по 40 мс, смена каждые 3 с, курсор pulse.

**Движение подтверждено:** да

## 4. https://21st.dev/@glasscn/components/highlight-text

**Назначение:** Цветные маркерные подложки

**Вывод:** Небольшой наклон и масштаб подложки помогают выделить слова без движения.

**Проверка:** Демо https://cdn.21st.dev/glasscn/highlight-text/default/bundle.1783714342384.html: видны три выделенных слова. Код использует статичные scale-x-110, scale-y-90 и skew-y-1, движения не обнаружено.

**Движение подтверждено:** нет

## 5. https://21st.dev/@glasscn/components/liquid-text

**Назначение:** Жидкая фактура внутри букв

**Вывод:** Маска текста с shader-фактурой может служить декоративным логотипом; необходима доступная подпись.

**Проверка:** Демо https://cdn.21st.dev/glasscn/liquid-text/default/bundle.1784681126981-7ab001c6-f5fd-4378-a767-b74231b78e25.html: canvas обнаружен, длина data URL 6638 не изменилась за 700 мс. Код shader speed 1, scale 4, innerDistortion .5; реальное движение не подтверждено.

**Движение подтверждено:** нет

## 6. https://21st.dev/@goodmotion/components/rubber-band-text

**Назначение:** Деформирующийся крупный логотип

**Вывод:** Медленная волна придаёт характер брендовой секции и требует отдельной текстовой альтернативы.

**Проверка:** Демо https://cdn.21st.dev/goodmotion/rubber-band-text/default/bundle.1794734103915-45bcd8da-74b8-4350-a962-dfaec0f1be63.html: canvas data URL 79358→79902 за 700 мс. Код демо autoPlay true, flowSpeed 1, waveCycles 1.35, mouseInfluence .85; влияние курсора отдельно не проверено.

**Движение подтверждено:** да

Лицензии и доступность вне описанного не проверены.
