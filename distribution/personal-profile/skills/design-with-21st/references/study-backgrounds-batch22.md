# 21st: backgrounds и text — партия 22

## 1. https://21st.dev/@abushaidislam7/components/text-scroll-reveal

**Назначение:** Последовательное раскрытие текста при прокрутке

**Вывод:** Использовать покомпонентное раскрытие слов для коротких маркетинговых тезисов.

**Проверка:** Живое демо https://cdn.21st.dev/abushaidislam7/text-scroll-reveal/default/bundle.1794991724818-5fff3ea3-b927-4879-b407-390a4c50c279.html: после прокрутки opacity первого слова 0.921→1. Код: scroll offsets start 0.82/end 0.42, spring stiffness 150, damping 28, mass .22; восемь пресетов. Другие пресеты отдельно не проверены.

**Движение подтверждено:** да

## 2. https://21st.dev/@ajith66310/components/imgtext-reveal-scroll-animation

**Назначение:** Изображения внутри крупной типографики

**Вывод:** Раскрывающиеся вставки создают визуальный ритм при прохождении секции.

**Проверка:** Живое демо https://cdn.21st.dev/ajith66310/imgtext-reveal-scroll-animation/default/bundle.1787474121395-f9f68a9a-69a3-420c-961c-2debe77798f5.html: ширина вставки 0→292 px после прокрутки. Код GSAP: desktop target 300 px, mobile 110 px, start top 85%, end top 40%, scrub 1, ease none; follower duration .5 s power3.out. Hover отдельно не измерен.

**Движение подтверждено:** да

## 3. https://21st.dev/@anurag-mishra22/components/animated-text

**Назначение:** Побуквенное появление заголовка

**Вывод:** Короткий stagger с тонким подчёркиванием выделяет заголовок; применять умеренно.

**Проверка:** Живое демо https://cdn.21st.dev/bundled/33.html: первая буква за 700 мс opacity 0→0.988 и y 20→0.223 px, следующая ещё проявлялась. Код: staggerChildren .5 s, delay .1 s, spring damping 12 stiffness 200; линия duration .8 s easeOut.

**Движение подтверждено:** да

## 4. https://21st.dev/@anurag-mishra22/components/text-three

**Назначение:** Печатающийся короткий текст

**Вывод:** Печать может обозначать генерацию короткой фразы, если не задерживает чтение.

**Проверка:** Живое демо https://cdn.21st.dev/bundled/25.html: пустая строка сменилась Namaste World! за 2 с. Код добавляет символ каждые 100 мс и одновременно проявляет контейнер за .5 с.

**Движение подтверждено:** да

## 5. https://21st.dev/@arihantcodes_1f7b8c4d/components/streaming-text

**Назначение:** Ответ AI с цитатами и последующими вопросами

**Вывод:** Отделять ссылки на источники и предлагаемые вопросы от основного ответа.

**Проверка:** Живое демо https://cdn.21st.dev/arihantcodes_1f7b8c4d/streaming-text/default/bundle.1789956716527-19d7b509-6a9f-457e-b1d6-e460aa3582ea.html: видны текст, две цитаты и два follow-up; демо передаёт streaming:false. Код задаёт появление follow-up 240 мс с задержкой по 50 мс и hover 150 мс, но движение и действия кнопок не подтверждены.

**Движение подтверждено:** нет

## 6. https://21st.dev/@Astryxdesign/components/astryx-chat-tokenized-text

**Назначение:** Выделение упоминаний и тегов в сообщениях

**Вывод:** Цветные текстовые токены помогают различать сущности внутри строки чата.

**Проверка:** Живое демо https://cdn.21st.dev/larsen66/astryx-chat-tokenized-text/default/bundle.1794432492706-6c027825-e2b7-40b3-90a5-0556cd47efab.html: видны @Cindy, #bug, #feature. Код задаёт blue/red/green и текстовые подписи; демонстрация статична, анимация и взаимодействие не подтверждены.

**Движение подтверждено:** нет

Лицензии и доступность вне описанного не проверены.
