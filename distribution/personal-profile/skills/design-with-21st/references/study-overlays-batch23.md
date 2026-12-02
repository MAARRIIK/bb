# Desktop overlays: batch 23

Проверено 2026-12-02 в desktop headless preview. Состояния проверены в демо, код движения изучен по бандлам; промежуточные кадры не оценены. Перед использованием отдельно проверить исходник, лицензию и зависимости.

## Приглашение попробовать голосовой режим

Источник: https://21st.dev/@beratberkayg/components/modal-card

**Урок.** Кратко описать возможности, ограничения и предложить начать или отложить.

**Подтверждение и ограничения.** Desktop preview сразу показал приглашение, Natural Conversations, Emotion and Tone, Start chatting и Maybe later. Нажатие Start chatting изменило фокус, но не изменило снимок. Код движения в бандле надёжно не идентифицирован. Переход и промежуточные кадры не проверены.

## Просмотр условий использования

Источник: https://21st.dev/@boardui/components/modal

**Урок.** Показывать дату обновления и полный текст условий в доступном для чтения окне.

**Подтверждение и ограничения.** Desktop preview: Review terms открыл Terms of service с датой и Close. Бандл задаёт переход opacity, scale и filter duration 300 мс cubic-bezier(.32,.72,0,1), opacity 0 на входе и выходе. Прокрутка, принятие и промежуточные кадры не проверены.

## Отмена подписки

Источник: https://21st.dev/@ddoemonn/components/modal

**Урок.** Перед отменой показать время прекращения оплаты и влияние на проекты.

**Подтверждение и ограничения.** Desktop preview: Cancel subscription открыл Cancel the Team plan с пояснением и Keep plan/Cancel plan; фокус на Keep plan. Бандл задаёт начальные opacity 0, scale .96, y 12, вход opacity .16 с и выход .15 с к scale .98/y 6. Отмена и промежуточные кадры не проверены.

## Пример модального окна

Источник: https://21st.dev/@deltacomponents/components/modal-drop

**Урок.** Предусмотреть явное закрытие и подсказку о клавише Escape.

**Подтверждение и ограничения.** Desktop preview: Open Modal показал Example Modal, ESC и Close modal; снимок представляет панель generic. Бандл содержит вариант входа y 40→0 со spring stiffness 400, damping 32, mass .7 и выход y 24 за .18 с; выбранный вариант не установлен. Escape и промежуточные кадры не проверены.

## Пример модального окна

Источник: https://21st.dev/@educalvolpz/components/basic-modal

**Урок.** Сочетать понятное закрытие и действия в содержимом окна.

**Подтверждение и ограничения.** Desktop preview: Open Modal показал Beautiful Modal с Close, Cancel и Confirm; снимок представляет панель generic. Бандл задаёт вход scale .9→1/y 20→0/opacity 0→1 со spring, выход scale .95/y 10 за .15 с. Escape, действия и промежуточные кадры не проверены.

## Пример модального окна

Источник: https://21st.dev/@educalvolpz/components/modal

**Урок.** Разместить заголовок, содержимое и явные действия в одном окне.

**Подтверждение и ограничения.** Desktop preview: Open Modal открыл dialog Beautiful Modal с Close, Cancel и Confirm. Бандл задаёт вход scale .96→1/y 16→0/opacity 0→1 со spring, выход scale .98/y 8 за .15 с. Escape, действия и промежуточные кадры не проверены.

