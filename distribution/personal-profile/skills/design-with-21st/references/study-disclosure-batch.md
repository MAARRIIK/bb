# Исследование disclosure-компонентов 21st

Проверено 2 декабря 2026 года. Девять новых компонентов из категорий Accordions, Tooltips и Steppers. Основа выводов — опубликованные JavaScript/CSS-бандлы демо; для Accessible Accordion дополнительно открыт реальный preview и проверен клик. Это анализ кода, не видеозапись и не подтверждение ощущения скорости в браузере.

## [a11y-accordion](https://21st.dev/@a11ypros/components/a11y-accordion)

**Назначение:** FAQ с нативным раскрытием.

**Урок:** Для простых раскрывающихся разделов использовать details/summary; поворот значка даёт сигнал состояния, а reduced motion его отключает.

**Доказательство:** Демо: клик по первому заголовку показал текст. В бандле CSS: вращение значка на 180°, переход .2s, prefers-reduced-motion отключает переход и поворот. Бандл: https://cdn.21st.dev/a11ypros/a11y-accordion/default/bundle.1790829296470-13d4efaf-d4da-4f77-9dfe-0d32e5c59147.html

## [interactive-icon-accordion](https://21st.dev/@abushaidislam7/components/interactive-icon-accordion)

**Назначение:** Аккордеон с иконками для набора возможностей.

**Урок:** Отдельно анимировать высоту и прозрачность ответа, а активный значок подчёркивать общей перемещаемой подложкой; следить за чрезмерной насыщенностью движения.

**Доказательство:** Бандл: кнопка с aria-expanded/aria-controls, height 0 → auto и opacity 0 → 1; значок поворачивается на 180°, контент появляется со смещением и blur; предусмотрены альтернативные состояния при reduced motion. Бандл: https://cdn.21st.dev/abushaidislam7/interactive-icon-accordion/default/bundle.1795281941215-b81f69fb-be43-4b30-ac41-9ff41d8957c6.html

## [accordion-underline](https://21st.dev/@ai2/components/accordion-underline)

**Назначение:** Компактный аккордеон с подчёркиванием.

**Урок:** Подчёркивание активного заголовка может одновременно обозначить выбор и сохранить компактную высоту строк.

**Доказательство:** Бандл: контент height 0 → auto и opacity за .25s, стрелка вращается за .2s, линия scaleX/opacity за .28s; при reduced motion длительности равны нулю. Бандл: https://cdn.21st.dev/ai2/accordion-underline/default/bundle.1790038838603-481f8663-255a-4017-b252-e468e6584f9c.html

## [a11y-tooltip](https://21st.dev/@a11ypros/components/a11y-tooltip)

**Назначение:** Контекстная помощь у поля или кнопки.

**Урок:** Открывать подсказку и по фокусу, и по наведению; связывать с управляющим элементом через aria-describedby.

**Доказательство:** Бандл: mouse enter/leave и focus/blur, role=tooltip, aria-describedby; CSS opacity .15s, при prefers-reduced-motion переход отключён. Бандл: https://cdn.21st.dev/a11ypros/a11y-tooltip/default/bundle.1790829350972-a54639c9-e0da-404a-87a6-f40e2ae4d50c.html

## [tooltip-group](https://21st.dev/@ddoemonn/components/tooltip-group)

**Назначение:** Подсказки группы соседних кнопок панели.

**Урок:** Для группы инструментов сохранять общую траекторию подсказки при переходе между соседними элементами и поддерживать Escape.

**Доказательство:** Бандл: общий layoutId, состояния warm/skipped/travel, pointer/focus/blur и Escape; появление через opacity/scale/blur, выход .12s, ветвь reduced motion с нулевой длительностью. Бандл: https://cdn.21st.dev/ddoemonn/tooltip-group/default/bundle.1785481040512-2fe35d72-a275-445c-b949-36550b9d611d.html

## [animated-tooltip](https://21st.dev/@dev.shejanmahamud/components/animated-tooltip)

**Назначение:** Короткие подписи к действиям.

**Урок:** Направление появления можно согласовать с положением подсказки; проверить разметку и клавиатуру перед внедрением.

**Доказательство:** Бандл: demo использует slide для четырёх направлений, default duration .15s, focus/blur и hover; spring-вариант stiffness 500, damping 25. В демо видна вложенная button в button; доступность не проверялась. Бандл: https://cdn.21st.dev/dev.shejanmahamud/animated-tooltip/default/bundle.1789957038387-d47a5722-703c-412a-9091-811c3fc2b5c1.html

## [quantity-stepper](https://21st.dev/@arihantcodes_1f7b8c4d/components/quantity-stepper)

**Назначение:** Изменение количества с ограничениями.

**Урок:** Для числового значения использовать границы и объявление изменения, а движение цифры направлять по изменению значения.

**Доказательство:** Бандл: aria-valuemin/max, Quantity, aria-live, pointer down/up/cancel и кнопки изменения; анимация цифры с enter/center/exit, spring; цена demo переходит за .15s. Бандл: https://cdn.21st.dev/arihantcodes_1f7b8c4d/quantity-stepper/default/bundle.1790143727039-972a67ec-3190-46f9-8a22-faa114441bb0.html

## [onboarding-stepper](https://21st.dev/@emiralbayrak038/components/onboarding-stepper)

**Назначение:** Последовательное заполнение профиля и рабочего пространства.

**Урок:** В пошаговом процессе сочетать видимый прогресс, возврат назад и завершение с краткой обратной связью.

**Доказательство:** Бандл: шаги Account, Workspace, Invite, Done; Back, пропуск приглашений и onFinish; подтверждающая галочка рисуется .45s после задержки .35s, значок появляется spring-анимацией. Бандл: https://cdn.21st.dev/emiralbayrak038/onboarding-stepper/default/bundle.1795791130507-4f8431e7-5aa2-430f-9014-07de95ea6add.html

## [thread-stepper](https://21st.dev/@ham7a311/components/thread-stepper)

**Назначение:** Навигация по этапам настройки.

**Урок:** Показывать выполненные, текущий и будущие шаги отдельно; разрешать возврат к пройденным, не открывая будущие этапы напрямую.

**Доказательство:** Бандл: data-state done/current/todo, aria-current=step, disabled для будущих шагов; текущий маркер пульсирует с периодом 2.4s; reduced motion выключает пульсацию и анимацию галочки. Бандл: https://cdn.21st.dev/ham7a311/thread-stepper/default/bundle.1792648782005-68253d2d-54d9-41eb-ab12-11db7987c4b7.html

## Границы проверки

Для остальных восьми примеров интерактивный сценарий, клавиатура, screen reader, визуальный вид на разных размерах и реальное восприятие анимации не проверены. Указанная поддержка reduced motion основана на коде соответствующего примера, не на ручной проверке настройки ОС. Лицензии, зависимости и доступность исходников для повторного использования отдельно не проверялись. Перед внедрением повторно проверить точную версию, исходник, лицензию и поведение в продукте.
