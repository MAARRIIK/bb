# 21st: backgrounds и text — партия 23

## 1. https://21st.dev/@avanishverma4/components/parallax-text-scroll

**Назначение:** Бегущие строки с реакцией на прокрутку

**Вывод:** Чередование направлений создаёт ритм для короткой декоративной строки.

**Проверка:** Демо https://cdn.21st.dev/avanishverma4/parallax-text-scroll/default/bundle.1758711254897.html: transform X −506→−577 px за 700 мс. Код baseVelocity −5/5/−3, spring damping 50 stiffness 400, диапазон скорости 0–1000→0–5; влияние прокрутки отдельно не измерено.

**Движение подтверждено:** да

## 2. https://21st.dev/@balick/components/expandable-text

**Назначение:** Раскрытие длинного текста по кнопке

**Вывод:** Ограничение строк сохраняет компактность, кнопка с aria-expanded сообщает состояние.

**Проверка:** Демо https://cdn.21st.dev/balick/expandable-text/default/bundle.1790887453634-946dc1f5-0b92-4690-8d72-bae4d348ab96.html: Show more меняет aria-expanded false→true и высоту 72→168 px. Код transition height 300 мс ease-out, отключение при reduced motion; промежуточный кадр не измерен.

**Движение подтверждено:** нет

## 3. https://21st.dev/@beratberkayg/components/glitch-text

**Назначение:** Акцент при наведении на текст

**Вывод:** Короткая цветная маска может выделять редкий интерактивный акцент; текст продублирован в доступном имени.

**Проверка:** Демо https://cdn.21st.dev/beratberkayg/glitch-text/default/bundle.1755206760400.html: после наведения overlay 3→242.8 px, clip-path изменился. Код transition 700 мс ease-in-out и shimmer 2 с infinite.

**Движение подтверждено:** да

## 4. https://21st.dev/@bundui/components/text-gradient-scroll

**Назначение:** Побуквенное раскрытие текста при прокрутке

**Вывод:** Плавное повышение контраста помогает проводить взгляд по короткой фразе.

**Проверка:** Демо https://cdn.21st.dev/bundled/1372.html: opacity выбранной буквы 0.05→1 после прокрутки. Код scroll offset start center/end center, opacity 0→1 по диапазонам букв, CSS transition .5 с.

**Движение подтверждено:** да

## 5. https://21st.dev/@chamaac/components/gif-text

**Назначение:** Видеофактура внутри крупного текста

**Вывод:** Заливка через background-clip даёт выразительный заголовок; нужен запасной контрастный вариант.

**Проверка:** Демо https://cdn.21st.dev/chamaac/gif-text/default/bundle.1783718419803.html: виден заголовок CHAMAAC; код загружает GIF и применяет background-clip:text, до загрузки pulse и transition colors 300 мс. Смена кадров GIF не измерена.

**Движение подтверждено:** нет

## 6. https://21st.dev/@daiwiikharihar/components/caution-tape-text

**Назначение:** Заголовок с появляющимися лентами

**Вывод:** Последовательные ярлыки могут выделять ключевые ценности в промо-секции.

**Проверка:** Демо https://cdn.21st.dev/daiwiikharihar/caution-tape-text/default/bundle.1794396666668-c811ecde-c99c-4a55-b5db-2999b15e758b.html: после клика replay opacity первой ленты 0→1 и scaleX 0→1 за секунду. Код duration .8 с, delay .2 + индекс×.25 с, cubic-bezier(.16,1,.3,1).

**Движение подтверждено:** да

Лицензии и доступность вне описанного не проверены.
