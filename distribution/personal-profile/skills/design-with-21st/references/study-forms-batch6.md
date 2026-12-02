# Формы: шестая партия

Проверка 2 декабря 2026: шесть новых демо и соответствующий код переходов проверены. Снимки подтверждают действия и состояния, но не визуальную плавность; reduced motion отдельно не проверялся. Ещё три кандидата (animated-form, star-wars-toggle-switch, toggle-switch-glass) не отобразились и не включены в зачёт.

## animated-checkbox

- Каталог: https://21st.dev/@tom_ui/components/animated-checkbox
- Назначение: Отметка выполненной задачи
- Вывод: Соединить появление галочки с зачёркиванием текста, чтобы два изменения сообщали об одном состоянии; проверить семантику управления.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/animated-checkbox/default/bundle.1773095672398.html: клик Buy groceries выполнен, но snapshot не отражает checked: триггер generic. Код: SVG pathLength 0→1 за .3с easeOut; линия текста width 0→100% spring duration .4 bounce .2; цвета 200мс. Плавность глазами, клавиатура и reduced motion не проверены.

## liquid-glass-toggle-switch

- Каталог: https://21st.dev/@pedro21062014/components/liquid-glass-toggle-switch
- Назначение: Переключатель режима интерфейса
- Вывод: Плавное перемещение и растяжение ползунка может подчеркнуть изменение состояния; сохранить видимую подпись и семантику switch.
- Основание и ограничения: Демо https://cdn.21st.dev/pedro21062014/liquid-glass-toggle-switch/default/bundle.1795395254459-5da9809b-2dfc-470f-b3ea-54de5adfc292.html: Dark Mode переключён из checked в unchecked. Код: обычный transform .34с cubic-bezier(.32,1.35,.55,1), фон дорожки .28с cubic-bezier(.25,1,.5,1); при drag transform .12с. Визуальная плавность, drag и reduced motion не проверены.

## shamayim-toggle-switch

- Каталог: https://21st.dev/@maxim.bort.devel/components/shamayim-toggle-switch
- Назначение: Коллекция переключателей с темами
- Вывод: Движение ползунка и изменение цвета иконки можно синхронизировать; каждому переключателю требуется доступное имя.
- Основание и ограничения: Демо https://cdn.21st.dev/maxim.bort.devel/shamayim-toggle-switch/default/bundle.1787272271665-2fb2fc3c-df0b-4a54-b1e5-be6aaffdb598.html: первый checkbox изменён на checked; snapshot не выявил доступного имени. Код: transition left .4с, положение checked 1.4375em, заливка иконки .4с. Плавность и reduced motion не проверены.

## aria-css-switch

- Каталог: https://21st.dev/@adobe/components/aria-css-switch
- Назначение: Переключатель настройки энергосбережения
- Вывод: У переключателя с текстовой подписью можно анимировать ползунок и состояние нажатия одним коротким переходом.
- Основание и ограничения: Демо https://cdn.21st.dev/adobe/aria-css-switch/default/bundle.1792498646145-eda685ad-be72-45ad-a480-b3f500f34d79.html: Low power mode переключён в checked. Код track и handle задаёт transition all .2с, при pressed handle scale 1.2 по X. Snapshot подтверждает состояние, но не промежуточную анимацию; reduced motion не проверен.

## aria-css-checkboxgroup

- Каталог: https://21st.dev/@adobe/components/aria-css-checkboxgroup
- Назначение: Группа настроек уведомлений
- Вывод: При выборе нарисованная галочка и подпись группы делают изменение понятным без зависимости только от цвета.
- Основание и ограничения: Демо https://cdn.21st.dev/adobe/aria-css-checkboxgroup/default/bundle.1792499023745-058092a2-1d4e-4858-a24d-dd18eadfd2e2.html: Product Updates отмечен. Код SVG: stroke-dasharray 22px, dashoffset 66→44, transition all .2с; рамка индикатора тоже .2с. Плавность и reduced motion не проверены.

## checkbox-1

- Каталог: https://21st.dev/@anubra266/components/checkbox-1
- Назначение: Подтверждение условий
- Вывод: Текст рядом с флажком остаётся доступным именем, а изменение цвета обозначает выбранное состояние.
- Основание и ограничения: Демо https://cdn.21st.dev/larsen66/checkbox-1/default/bundle.1756418319876.html: Accept terms and conditions отмечен. Код: transition-all duration-200 на рамке и фоне, checked задаёт синий фон и границу; иконка появляется через indicator. Плавность и reduced motion не проверены.

