# Desktop: уведомления — партия 6

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [notifications-1](https://21st.dev/@felipemenezes098/components/notifications-1)

**Задача:** Матрица каналов уведомлений по категориям.

**Решение:** Подписи каждой пары категории и канала позволяют управлять настройками без неоднозначности.

**Свидетельство и границы:** 02.12.2026: живой bundle https://cdn.21st.dev/felipemenezes098/notifications-1/default/bundle.1785464766059-3158d9c1-b887-47e3-826c-3f4b066b8e79.html: переключатель Mentions and replies via SMS сменился на checked. Код меняет только выбранную пару и задаёт thumb transition-transform, checked translate-x-4; длительность не установлена. Сохранение после перезагрузки и reduced motion не проверены.

## [notification-center](https://21st.dev/@infiniterraetincelle/components/notification-center)

**Задача:** Центр уведомлений с восстановлением удалённого.

**Решение:** Undo после удаления защищает от случайного действия и должен восстанавливать счётчики.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/infiniterraetincelle/notification-center/default/bundle.1795783638137-4fad821f-54c5-4d8f-9cf6-135def42c10e.html Dismiss изменил All 6→5 и Unread 3→2, Undo вернул 6 и 3. Код задаёт появление панели Undo с opacity 0→1, y 6→0 за 0,2 с; ветка reduced motion задаёт нулевую длительность. Сам режим не проверялся.

## [notification-stack](https://21st.dev/@ppramanik62/components/notification-stack)

**Задача:** Раскрывающаяся стопка уведомлений.

**Решение:** Стопка экономит место, а явное раскрытие предоставляет доступ к отдельным действиям.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ppramanik62/notification-stack/default/bundle.1790350296374-1ba22ad2-26ed-46d9-9f2f-0f5dc7c73ffa.html Expand раскрыл четыре кнопки удаления и aria-expanded. Код использует spring duration 0,2 с bounce 0,12 для раскрытия; при reduced motion duration 0. Свайп, закрытие и reduced motion не проверялись.

## [illos-notifications-popover](https://21st.dev/@navedux/components/illos-notifications-popover)

**Задача:** Группировка новых и предыдущих уведомлений.

**Решение:** Отмечайте все прочитанными, сохраняя сообщения и давая подтверждение действия.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/navedux/illos-notifications-popover/default/bundle.1793692097873-45309c2f-1bf2-40f3-be28-a64125653b95.html Mark all read убрал 2 unread, отключил кнопку и объявил All notifications marked as read. Код встроенной иллюстрации содержит keyframes 3,25 с linear и отключение при reduced motion; это параметры иллюстрации, не перехода списка. Режим reduced motion не проверен.

## [notifications-carousel](https://21st.dev/@ruixen.ui/components/notifications-carousel)

**Задача:** Просмотр уведомлений по одному.

**Решение:** Навигация в обе стороны удобна для компактного представления; кнопкам стрелок нужны доступные названия.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ruixen.ui/notifications-carousel/default/bundle.1757249323158.html следующая карточка сменила Welcome на System Update, предыдущая вернула Welcome. Кнопки в снимке без названий. Код задаёт transition-all duration-300 карточке и циклический индекс, но анимация смены текста и reduced motion не проверены.

## [notifications-alt](https://21st.dev/@ruixen.ui/components/notifications-alt)

**Задача:** Компактный список уведомлений с ссылкой и дополнительной информацией.

**Решение:** В одной панели могут сочетаться обычные сообщения и ссылка, если их роли очевидны.

**Свидетельство и границы:** 02.12.2026: в живом bundle https://cdn.21st.dev/ruixen.ui/notifications-alt/default/bundle.1757213701989.html кнопка 3 открыла список из трёх сообщений со ссылкой /docs; второе нажатие сменило aria-expanded на false. Код содержит ссылку и tooltip, явные параметры анимации popover не установлены. Tooltip и reduced motion не проверены.
