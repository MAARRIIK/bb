# Исследование disclosure-компонентов 21st: партия 13

Проверено 2 декабря 2026 года: шесть новых примеров, клик и снимок через 700 мс, а также просмотр опубликованного бандла.

## [accordion-04 — @designali-in](https://21st.dev/@designali-in/components/accordion-04)

**Назначение:** Разделы портфолио.

**Урок:** Сохранять ясные заголовки и раскрывать биографическую деталь по запросу.

**Доказательство:** Клик Who am I? открыл region. CSS определяет accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/designali-in/accordion-04/default/bundle.1760070246877.html

## [accordion-05 — @designali-in](https://21st.dev/@designali-in/components/accordion-05)

**Назначение:** Нумерованные разделы портфолио.

**Урок:** Использовать номер как дополнительный ориентир в коротком списке.

**Доказательство:** Клик Who am I? открыл region. CSS определяет accordion-down/up .2s ease-out. Бандл: https://cdn.21st.dev/designali-in/accordion-05/default/bundle.1760070434562.html

## [liquid-glass-accordion — @obaidqatan](https://21st.dev/@obaidqatan/components/liquid-glass-accordion)

**Назначение:** FAQ со стеклянной поверхностью.

**Урок:** При декоративном оформлении сохранять простой переход к ответу.

**Доказательство:** Клик What is Liquid Glass? скрыл ранее видимый ответ; expanded в снимке кнопки не отражено. Код height/opacity .3s easeInOut, поворот стрелки .2s. Бандл: https://cdn.21st.dev/obaidqatan/liquid-glass-accordion/default/bundle.1790395207825-c271a845-cf3d-4699-a28c-bc2dcf642ead.html

## [accordion — @redrob-labs](https://21st.dev/@redrob-labs/components/accordion)

**Назначение:** Ответы о подборе кандидатов.

**Урок:** Показывать дополнительный счётчик рядом с заголовком, если он помогает понять содержание.

**Доказательство:** Клик Where do candidates come from? открыл region. CSS поворачивает стрелку на 180°, при reduced motion отключает её transition; конкретная длительность через переменную не установлена. Бандл: https://cdn.21st.dev/redrob-labs/accordion/default/bundle.1791964687689-93fa4b3f-a1a2-49d7-93e8-cff940fb9608.html

## [accordion — @pmalay694](https://21st.dev/@pmalay694/components/accordion)

**Назначение:** FAQ о тарифах.

**Урок:** Давать краткие ответы о тарифе без ухода со страницы.

**Доказательство:** Клик Can I change plans later? открыл region. Код анимирует поворот индикатора и масштаб вертикальной линии; точные параметры перехода не установлены. Бандл: https://cdn.21st.dev/pmalay694/accordion/default/bundle.1794989551143-b91d86a2-c6fd-4a19-987f-7e1595414d02.html

## [accordion — @ddoemonn](https://21st.dev/@ddoemonn/components/accordion)

**Назначение:** Информация о доставке и возврате.

**Урок:** Показывать ключевую сводку рядом с заголовком и подробности по раскрытию.

**Доказательство:** Клик Returns переключил expanded с Shipping, показал ссылку на политику. Код: высота spring stiffness 480/damping 40/mass .6; opacity вход .18s, выход .14s, reduced motion duration 0. Закрытая region сохраняется в снимке. Бандл: https://cdn.21st.dev/ddoemonn/accordion/default/bundle.1785472426900-c597a8dc-43a8-4b6c-a3c0-b3b6170cd61d.html

## Ограничения

Проверено по одному сценарию; визуальное качество и длительность движения не измерялись. Клавиатура, screen reader, reduced motion на уровне ОС, быстрое переключение и узкие экраны не проверены. Лицензии, зависимости и доступность исходников для внедрения не проверены.
