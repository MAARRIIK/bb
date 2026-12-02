# Desktop: уведомления — партия 5

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [notification-stack](https://21st.dev/@flohoeller/components/notification-stack)

**Задача:** Последовательная стопка объявлений с действиями.

**Решение:** После закрытия верхнего объявления следующая карточка может занять его место; действие и закрытие должны различаться.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/flohoeller/notification-stack/default/bundle.1792642120336-b13e0dec-fbdc-43ad-b073-2e1762d922d3.html после Dismiss Dark mode is here верхней стала Scheduled maintenance. Код: уход x +40 px и scale 0,98 за 320 мс, opacity 240 мс; перестроение transform 460 мс, opacity 300 мс. CSS отключает переходы при reduced motion, но режим не проверялся.

## [notification-stack](https://21st.dev/@kokonutd/components/notification-stack)

**Задача:** Компактная стопка уведомлений с раскрытием списка.

**Решение:** Команда Show all раскрывает скрытые карточки и даёт доступ к их отдельному закрытию.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/kokonutd/notification-stack/default/bundle.1792480814237-04fe9ef6-77a3-4c7d-8e2f-0ccd912ee1b2.html Show all сменилась на Show less, и стали доступны четыре карточки. Код содержит физическую анимацию возврата при свайпе и ветку reduced motion, а также opacity содержимого 200 мс; параметры раскрытия и свайп в браузере не проверены.

## [notifications-toggle](https://21st.dev/@ruixen.ui/components/notifications-toggle)

**Задача:** Переключение между просмотром уведомлений по одному и списком.

**Решение:** Смена режима помогает просмотреть поток целиком, но кнопкам режима и навигации нужны доступные названия.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ruixen.ui/notifications-toggle/default/bundle.1757250222012.html кнопка режима переключила одно Welcome на список из трёх уведомлений. В снимке кнопки без доступных названий. Код задаёт карточке transition-all duration-300, но не подтверждает анимацию смены текстов; обратный переход и reduced motion не проверены.

## [notification-inbox-popover](https://21st.dev/@ruixen.ui/components/notification-inbox-popover)

**Задача:** Просмотр входящих уведомлений и управление непрочитанными.

**Решение:** Фильтр Unread и Mark all as read позволяют убрать счётчик без удаления истории.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ruixen.ui/notification-inbox-popover/default/bundle.1758997194975.html Unread показал две строки; Mark all as read убрал счётчик и показал No notifications. Код подтверждает изменение unread и фильтрацию; параметры движения popover не установлены, возврат к All и reduced motion не проверены.

## [avatar-notifications](https://21st.dev/@ruixen.ui/components/avatar-notifications)

**Задача:** Список социальных уведомлений с аватарами.

**Решение:** После очистки покажите явное пустое состояние; кнопки открытия и очистки должны иметь доступные названия.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ruixen.ui/avatar-notifications/default/bundle.1757268643996.html открытие показало Alice и Bob, очистка — No messages. Обе иконки в снимке без названий. Код использует animate-ping для индикатора при наличии сообщений; параметры и reduced motion этой CSS-анимации не установлены.

## [notification](https://21st.dev/@alexisroe/components/notification)

**Задача:** Краткие сообщения разных уровней важности.

**Решение:** Визуально различайте info, warning и error и сохраняйте текст результата достаточно долго для чтения.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/alexisroe/notification/default/bundle.1792650253103-430188a2-34ac-43dc-86dd-d251f107357f.html Warning показал status Check your input, через 4,3 с он исчез. Код задаёт общий таймер 4000 мс, который при новом сообщении перезапускается и затем очищает всю стопку. В проверенных правилах notification CSS явной анимации не найдено; несколько сообщений и reduced motion не проверены.
