# 21st: backgrounds и text — партия 30

## 1. https://21st.dev/@goodmotion/components/y2k-dreamy-text

**Назначение:** Волна свечения по тексту

**Вывод:** Последовательное свечение помогает придать брендовой типографике характер; применять к короткому тексту.

**Проверка:** Демо https://cdn.21st.dev/orvillemaggart709/y2k-dreamy-text/default/bundle.1794296233548-914c22a4-af51-4f7b-8868-d1b5022e8723.html: scale первой буквы 1.091→1.146 и blur .944→1.144 px за 700 мс. Код autoSweepDuration 10 с, scaleBoost 1.21, hoverProximity 150; hover отдельно не измерен.

**Движение подтверждено:** да

## 2. https://21st.dev/@grootstudio/components/gradient-text-fill

**Назначение:** Движущаяся градиентная заливка заголовка

**Вывод:** Мягкие перекрывающиеся цветовые пятна создают живую типографику.

**Проверка:** Демо https://cdn.21st.dev/grootstudio/gradient-text-fill/default/bundle.1783718625307.html: top пятна 0→1.47 px и border-radius изменился за 700 мс. Код gradient-border 6 с и перемещение 12 с ease-in-out infinite alternate; reduced motion отключает orb-анимацию.

**Движение подтверждено:** да

## 3. https://21st.dev/@grootstudio/components/text-frame

**Назначение:** Заголовок в рисующейся рамке

**Вывод:** Рамка с угловыми метками создаёт редакторский акцент вокруг короткого названия.

**Проверка:** Демо https://cdn.21st.dev/grootstudio/text-frame/default/bundle.1790214805109-160a7cba-c090-4edc-8578-508e84f6ce62.html: виден Groot Studio; выбранный span оставался opacity 1. Код текста .5 с blur 10→0, SVG clip spring с delay .5 с и углы delay .88 с; изменение не измерено.

**Движение подтверждено:** нет

## 4. https://21st.dev/@hamidonsol/components/text-scramble

**Назначение:** Раскрытие заголовка случайными символами

**Вывод:** Краткая последовательность символов подчёркивает технологический стиль, но временно затрудняет чтение.

**Проверка:** Демо https://cdn.21st.dev/addstegeman/text-scramble/default/bundle.1765217751434.html: пустой h1 сменился Unbreakable UI за 700 мс. Код каждые 50 мс закрепляет очередной символ; промежуточный набор знаков не снимался.

**Движение подтверждено:** да

## 5. https://21st.dev/@harshjadhavconnect/components/hyper-text

**Назначение:** Scramble при наведении

**Вывод:** Эффект уместен как небольшой интерактивный акцент на слове.

**Проверка:** Демо https://cdn.21st.dev/componentry/hyper-text/default/bundle.1783715127296.html: после hover буквы Hyper Text сменились случайными. Код duration 800 мс, интервал duration/(длина×10), шаг прогресса .1.

**Движение подтверждено:** да

## 6. https://21st.dev/@harshjadhavconnect/components/text-repel

**Назначение:** Буквы отталкиваются от курсора

**Вывод:** Небольшое смещение делает заголовок отзывчивым, сохраняя исходную строку в aria-label.

**Проверка:** Демо https://cdn.21st.dev/componentry/text-repel/default/bundle.1785375796746-06c7eceb-0a8a-412a-aa98-6882a8756caf.html: после hover transform первой буквы none→translateX −7.71 px с поворотом. Код radius 120 px, strength 45, spring stiffness 180 damping 14 mass .4.

**Движение подтверждено:** да

Лицензии и доступность вне описанного не проверены.
