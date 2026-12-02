# Разбор источников для инженерных интерфейсов

В каталоге 615 источников. По итогам разбора у 315 есть применимый приём и конкретная проверка, 95 полезны для контекста, для 205 применение в этом сценарии не подтверждено. В числах считаются источники. Один приём может встречаться у нескольких авторов. В финальном проходе работали десять субагентов, использовавших и проверивших доступные заметки предыдущего прохода.

Для выбора приёма выполни `node <skill-dir>/scripts/find-tools.mjs --lessons <слово>`. Например, попробуй `ошибк`, `типограф`, `фокус`, `метрик` или `contrast`. Важные для текущего экрана рекомендации проверь на настоящем содержимом. Подтверждение описания в исходном материале и проверка поведения в работающем проекте — разные этапы.

## Типографика длинных списков

Сочетайте ограниченную ширину текста, умеренную типографическую иерархию и верхнее выравнивание многострочных строк.

Откройте список сервисов с длинными именами и страницу документации на широком и узком экранах; проверьте переносы и читаемость. [break-ui](https://github.com/emilkowalski/skills/blob/main/skills/break-ui/SKILL.md#L104) · [ui-craft-minimal](https://github.com/educlopez/ui-craft/blob/main/plugins/claude-directory/skills/ui-craft-minimal/SKILL.md#L50) · [ui-craft-minimal](https://github.com/educlopez/ui-craft/blob/main/skills/ui-craft-minimal/SKILL.md#L54)

## Метрики и ожидание

Показывайте реальные данные состояния: подписанный порог на графике и достоверный индикатор загрузки, заранее резервируя место для асинхронного содержимого.

На панели мониторинга проверьте подпись порога, ожидание без известного процента и отсутствие сдвига при загрузке графика. [visant-motion](https://github.com/pedrojaques99/visant-skills-public/blob/main/visant-motion/SKILL.md#L96) · [visant-refine](https://github.com/pedrojaques99/visant-skills-public/blob/main/visant-refine/SKILL.md#L144) · [high-perf-browser](https://github.com/wondelai/skills/blob/main/high-perf-browser/SKILL.md#L142)

## Проверка состояний

Проверяйте компоненты по матрице состояний и ширин, фиксируя данные и анимацию для повторяемых снимков.

Снимите список деплоев в состояниях загрузки, ошибки и пустого списка на мобильной и настольной ширине. [interface-review](https://github.com/jakubkrehel/skills/blob/main/skills/interface-review/SKILL.md#L88) · [design-qa](https://github.com/plugin87/ux-ui-agent-skills/blob/main/.claude/skills/design-qa/SKILL.md#L33)

## Ошибки и фокус

В сценарии ошибки и подтверждения соединить понятное объяснение следующего шага с управлением фокусом диалога.

Вызвать ошибку деплоя, прочитать причину и действие, затем открыть и закрыть диалог клавиатурой и проверить возврат фокуса. [ux-writing](https://github.com/plugin87/ux-ui-agent-skills/blob/main/.claude/skills/ux-writing/SKILL.md#L35) · [accessibility-audit](https://github.com/rampstackco/claude-skills/blob/main/dist/codex/.agents/skills/accessibility-audit/SKILL.md#L112)

## Пустой раздел

На экране ресурсов показывайте понятное пустое состояние с действием, а при ошибке ввода — конкретную причину и способ исправления рядом с полем.

Открыть пустой список развёртываний, создать запись и вызвать ошибку в поле; проверить действие и подсказку. [onboarding-ux](https://github.com/jezweb/claude-skills/blob/main/plugins/dev-tools/skills/onboarding-ux/SKILL.md#L40) · [ux-writing](https://github.com/content-designer/ux-writing-skill/blob/main/SKILL.md#L85) · [ux-writing](https://github.com/Owl-Listener/designer-skills/blob/main/designer-toolkit/skills/ux-writing/SKILL.md#L16)

## Перенос визуального решения

Переводите наблюдаемые свойства референсов в согласованные токены и сравнивайте результат в одинаковых условиях.

Сопоставить типографику DevOps-страницы с принятой шкалой и проверить снимки до и после на одинаковых размерах. [premium-visual-reference-library](https://github.com/TheGoat395/Codex-Skills/blob/main/skills/premium-visual-reference-library/SKILL.md#L17) · [tailwind-design-tokens](https://github.com/TheGoat395/Codex-Skills/blob/main/skills/tailwind-design-tokens/SKILL.md#L28) · [visual-regression-lab](https://github.com/TheGoat395/Codex-Skills/blob/main/skills/visual-regression-lab/SKILL.md#L14)
