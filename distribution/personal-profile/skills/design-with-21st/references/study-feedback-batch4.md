# Desktop: уведомления — партия 4

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [notifications-filter](https://21st.dev/@ruixen.ui/components/notifications-filter)

**Задача:** Фильтрация уведомлений в раскрывающемся списке.

**Решение:** Категории в самом списке позволяют быстро найти важные сообщения, сохраняя общий счётчик на кнопке.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/ruixen.ui/notifications-filter/default/bundle.1757256850521.html: кнопка 4 открыла диалог с четырьмя строками; Alerts оставил Security Alert. Код подтверждает фильтр по category, параметры анимации открытия не установлены; закрытие и reduced motion не проверены.

## [notifications-with-actions](https://21st.dev/@ruixen.ui/components/notifications-with-actions)

**Задача:** Дополнительные действия над уведомлением.

**Решение:** Действия можно раскрыть внутри строки, но иконкам нужны доступные названия, чтобы различать команды.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ruixen.ui/notifications-with-actions/default/bundle.1757214873493.html открытие действий первой строки показало три кнопки; удаление уменьшило счётчик с 3 до 2. Код задаёт смещение текста x 0→−40 px за 0,2 с; кнопки в снимке не имели доступных названий. Обратный переход и reduced motion не проверены.

## [notification-center](https://21st.dev/@baileyrosen3/components/notification-center)

**Задача:** Центр уведомлений с непрочитанными и пустым состоянием.

**Решение:** Отделяйте прочтение от удаления: Mark all read сохраняет историю, Clear показывает пустое состояние.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/baileyrosen3/notification-center/default/bundle.1787590892751-f49298e4-2933-4303-910b-c756d22cde68.html: Mark all read убрал соответствующую кнопку и оставил пять строк, Clear показал You're all caught up и Nothing pending. Код устанавливает задержку между строками 60 мс; наличие и длительность визуальной анимации строк не установлены, reduced motion не проверен.

## [notification-stack](https://21st.dev/@emiralbayrak038/components/notification-stack)

**Задача:** Стопка событий с явным раскрытием и удалением.

**Решение:** Явная кнопка раскрытия дополняет hover и делает содержимое доступным без наведения.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/emiralbayrak038/notification-stack/default/bundle.1795981102924-9710fa38-a2b0-41dc-950c-6ddf69a30f51.html кнопка Expand сменилась на Collapse с pressed после нажатия. Код задаёт spring stiffness 380 damping 32, выход 0,18 с; свайп за предел 90 px или 600 px/с удаляет с движением 0,22 с, иначе возвращает spring 500/30. Свайп, обратное раскрытие и reduced motion не проверены.

## [live-notification-feed](https://21st.dev/@dhxwhy/components/live-notification-feed)

**Задача:** Лента событий с контекстными действиями и последовательным появлением.

**Решение:** Уведомления разных типов могут содержать контекстное действие, а поступление новых событий — объявляться отдельно.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/dhxwhy/live-notification-feed/default/bundle.1791525343551-19ee4ab7-1b64-48ed-976f-64a7ee132d4d.html в ленту добавились Parcel, Messages, Account, Ride и Airline; нажатие Accept убрало кнопки ответа из Calendar. Код демонстрации задаёт autoplay, интервал 1500 мс, initial 3 и loop. Параметры движения карточек, сохранность ответа после повтора и reduced motion не проверены.

## [halo-notification](https://21st.dev/@cult-ui/components/halo-notification)

**Задача:** Краткое подтверждение успешного сохранения с закрытием.

**Решение:** Подтверждение может сообщать результат и дальнейшее действие, предоставляя явную кнопку закрытия.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/cult-ui/halo-notification/default/bundle.1790875906070-08de8bac-4b3d-4f4a-8c9f-dba0fe475725.html после Dismiss notification исчез из дерева в течение 500 мс. Код задаёт opacity и смещение 12 px за 0,2 с easeOut; символы появляются с шагом 0,018 с и длительностью 0,16 с. Код содержит ветку reduced motion 0,12 с без посимвольной анимации; режим и повторное появление не проверены.
