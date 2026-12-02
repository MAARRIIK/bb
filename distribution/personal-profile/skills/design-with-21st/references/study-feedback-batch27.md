# Desktop: загрузка — партия 27

Проверено 2 декабря 2026 года в живых desktop-демо и опубликованных бандлах. Лицензии, зависимости и готовность к импорту отдельно не проверялись.

## [v-spinner-14](https://21st.dev/@cnippet-dev/components/v-spinner-14)

**Задача:** Вход с состояниями отправки и завершения.

**Решение:** Во время отправки блокируйте поля и заменяйте подпись кнопки конкретным действием.

**Свидетельство и границы:** Живой https://cdn.21st.dev/cnippet.dev/v-spinner-14/default/bundle.1784386420781-1847a16f-2f51-4b21-b919-aab9b3538983.html: после Sign in поля и кнопка disabled, подпись Signing in, spin продвинулся на 500 мс при длительности 1 с; затем Signed in. Код использует таймер 2 с, реальная авторизация и reduced motion не проверены.

**Движение проверено:** да

## [v-spinner-6](https://21st.dev/@cnippet-dev/components/v-spinner-6)

**Задача:** Ожидание настройки рабочего пространства.

**Решение:** Соедините индикатор с названием процесса и ориентиром по времени.

**Свидетельство и границы:** Живой https://cdn.21st.dev/cnippet.dev/v-spinner-6/default/bundle.1784445207111-99e97198-3456-4f9a-a465-5a7ac898bba3.html: Setting up your workspace и status Loading; transform изменился, spin длится 1 с. Реальная настройка и reduced motion не проверены.

**Движение проверено:** да

## [v-spinner-7](https://21st.dev/@cnippet-dev/components/v-spinner-7)

**Задача:** Статусы соединения и повторной попытки.

**Решение:** Текст состояния и номер попытки добавляют смысл одинаковому индикатору.

**Свидетельство и границы:** Живой https://cdn.21st.dev/cnippet.dev/v-spinner-7/default/bundle.1784427946546-48f839c3-0c67-4e84-9338-f117dbe8edf0.html: Checking availability, Connected — syncing data и Reconnecting — attempt 3 of 5; три status Loading, transform изменился, spin 1 с. Переходы между состояниями, реальная сеть и reduced motion не проверены.

**Движение проверено:** да

## [spinner](https://21st.dev/@coss.com/components/spinner)

**Задача:** Минимальный индикатор ожидания.

**Решение:** Даже у отдельного символа полезно доступное название состояния.

**Свидетельство и границы:** Живой https://cdn.21st.dev/coss.com/spinner/default/bundle.1774362498994.html: status Loading, transform изменился и spin продвинулся на 483 мс при длительности 1 с. Кривая, reduced motion и реальная загрузка не проверены.

**Движение проверено:** да

## [loading-button-spinner](https://21st.dev/@coss.com/components/loading-button-spinner)

**Задача:** Кнопка в состоянии ожидания.

**Решение:** Заблокированная кнопка с текстом и статусом явно обозначает текущую операцию.

**Свидетельство и границы:** Живой https://cdn.21st.dev/coss.com/loading-button-spinner/default/bundle.1789996099226-322f17b3-aa3d-42dd-b502-be51281431b8.html: disabled button Loading, status Loading, transform менялся, spin 1 с. Демо статически disabled; переходы, reduced motion и реальная операция не проверены.

**Движение проверено:** да

## [8bit-spinner](https://21st.dev/@theorcdev/components/8bit-spinner)

**Задача:** Индикатор ожидания в пиксельной стилистике.

**Решение:** Стилизованный индикатор остаётся понятнее с текстом Loading и статусом.

**Свидетельство и границы:** Живой https://cdn.21st.dev/larsen66/8bit-spinner/default/bundle.1779970158842.html: status Loading и текст, transform изменился, spin 1 с. Код также описывает вариант diamond с opacity 0,8 с ease-in-out и задержками 0–0,7 с; этот вариант отдельно не проверен. Reduced motion и реальная загрузка не проверены.

**Движение проверено:** да
