# Dropdown menus: шестая выборка

2 декабря 2026 г.; опубликованные desktop demo и код бандлов. Параметры движения приведены по коду, а не как измерение кадров. Лицензия и пригодность для копирования отдельно не проверены.

## [dropdown-menu5 — bundui](https://21st.dev/@bundui/components/dropdown-menu5)

**Задача:** Сгруппированные действия в меню.  
**Вывод:** Разделяйте группы действий заголовками и разделителем.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/bundui/dropdown-menu5/default/bundle.1787254995423-640f6ac7-08e0-4116-9249-e7d4d57bf49d.html: клик раскрыл группы Copy/Edit и Group/Clone/Delete. Код содержит fade, zoom 95% и slide по стороне; точная длительность и применимость исследованного класса к конкретному слою не установлены. Действия, клавиатура и reduced motion не проверены.

## [theme-dropdown — designali-in](https://21st.dev/@designali-in/components/theme-dropdown)

**Задача:** Выбор темы интерфейса.  
**Вывод:** Сохраняйте текущее значение темы в триггере и предлагайте системный режим.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/designali-in/theme-dropdown/default/bundle.1752763017643.html: выбор Dark сменил обе видимые подписи Light на Dark. Код меню содержит fade, zoom 95% и slide по стороне; длительность не установлена. Фактическое сохранение, клавиатура и reduced motion не проверены.

## [shifting-dropdown — hurerag24](https://21st.dev/@hurerag24/components/shifting-dropdown)

**Задача:** Навигационное меню с несколькими разделами.  
**Вывод:** При переходе между соседними разделами меняйте содержимое на месте и сохраняйте понятную группировку ссылок.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/hurerag24/shifting-dropdown/default/bundle.1768122520841.html: Products открыл группы продуктов; Pricing заменил их ссылками Startup, Scaleup и Enterprise. Код: переход содержимого opacity/x с начальным смещением ±100 за .25 с easeInOut, указатель перемещается за .25 с; поворот стрелки 200 мс. Hover, ссылки и reduced motion не проверены.

## [dropdown-10 — felipemenezes098](https://21st.dev/@felipemenezes098/components/dropdown-10)

**Задача:** Контекстные действия над объектом.  
**Вывод:** Отделяйте удаление разделителем от обычных действий.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/felipemenezes098/dropdown-10/default/bundle.1785556522969-8f689961-5e09-4696-8982-b11c773de05c.html: Open actions показал Rename, Duplicate, Favorite и отдельно Delete. Код: fade/zoom 95% и slide по стороне; CSS задаёт fallback длительности .15 с, фактическое разрешённое значение не измерено. Действия и reduced motion не проверены.

## [dropdown-12 — felipemenezes098](https://21st.dev/@felipemenezes098/components/dropdown-12)

**Задача:** Позиционирование контекстного меню.  
**Вывод:** Настраивайте сторону и выравнивание меню согласно месту триггера и доступному пространству.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/felipemenezes098/dropdown-12/default/bundle.1785550133725-af378b2c-0ef3-46c1-911e-355c5df198ad.html: Side right открыл меню Edit/Duplicate/Archive; код задаёт side right, align start, а соседние примеры align start/end. Общий код dropdown содержит fade/zoom/slide, численная длительность не установлена. Геометрию у краёв и reduced motion не проверяли.

## [dropdown-14 — felipemenezes098](https://21st.dev/@felipemenezes098/components/dropdown-14)

**Задача:** Выбор одной темы из трёх.  
**Вывод:** Радиогруппа явно показывает текущий вариант и позволяет сменить выбор внутри меню.  
**Доказательство и ограничения:** Desktop live bundle https://cdn.21st.dev/felipemenezes098/dropdown-14/default/bundle.1785557942069-37da0c8c-f1d9-4174-909f-39f33828234d.html: в меню System был выбран, после клика Dark стал checked. Код хранит локальное значение, не доказывая изменение темы приложения; меню использует fade/zoom 95% и slide по стороне, длительность не установлена. Сохранение и reduced motion не проверены.
