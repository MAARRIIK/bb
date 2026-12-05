# Источники иконок прототипа

Brain и основные Hugeicons — точные SVG принятых artboards dialog-v2/accounts-v2/teams-v1. Paths не перерисованы; карта семантических имён и файлов — assets/icon-sources.json. Исходная версия: @hugeicons/core-free-icons4.3.5 по документации artboards. Дополнительные Play, Pause, Mic01, Computer, Maximize01, Minimize01, View — точные node arrays уже установленного @hugeicons/core-free-icons4.2.3. Лицензии Hugeicons приложены; зависимости не устанавливались.

## Активные provider marks

Пользователь попросил реальные цветные знаки без grayscale/invert. В текущем API шесть провайдеров: Codex, Claude Code, Antigravity, Qwen Code, Kimi Code, Ollama. Gemini CLI в API и каталоге не используется.

- Codex: точный native SVG `bb-provider-connections/plugins/provider-codex/icons/codex.svg`, локальная копия assets/providers/codex-native.svg. Это монохромный знак OpenAI с currentColor; встроен inline и наследует светлый текст на тёмном фоне. Цветной логотип для него не придумывался.
- Antigravity: точный native color PNG `bb-provider-connections/apps/app/src/assets/workspace-open-target-icons/antigravity.png`, локальная копия assets/providers/antigravity-native.png. Байт-в-байт, без цветовых фильтров.
- Claude Code: готовый [Claude color SVG](https://github.com/lobehub/lobe-icons/blob/master/packages/static-svg/icons/claude-color.svg), локальная копия assets/providers/claude-color.svg, исходный fill #D97757.
- Qwen Code: готовый [Qwen color SVG](https://github.com/lobehub/lobe-icons/blob/master/packages/static-svg/icons/qwen-color.svg), локальная копия assets/providers/qwen-color.svg, исходный fill #082dff.
- Kimi Code: готовый [Kimi color SVG](https://github.com/lobehub/lobe-icons/blob/master/packages/static-svg/icons/kimi-color.svg), локальная копия assets/providers/kimi-color.svg, исходный fill #1783FF и currentColor.
- Ollama: настоящий [Ollama SVG](https://github.com/lobehub/lobe-icons/blob/master/packages/static-svg/icons/ollama.svg) из того же MIT LobeHub Icons, локальная копия assets/providers/ollama.svg. Знак ламы сохраняет исходный currentColor и отображается светлым на тёмном фоне без фильтров; цветной бренд для него не выдумывался.

Для Claude/Qwen/Kimi native IDE содержит только currentColor-версии; поэтому взяты готовые цветные SVG из MIT-пакета LobeHub Icons. Лицензия — assets/providers/LICENSE-LOBE-ICONS.txt. Пакет сторонний, эти SVG не выдаются за исходники IDE. Цвета, paths и геометрия скопированных файлов не менялись. Inline-рендер добавляет только class и aria-hidden к корневому svg; currentColor сохраняет контраст. Фильтры invert/grayscale отключены для всех provider marks. Новых градиентов не создано.

window.icon(name) возвращает только статический SVG из whitelist; неизвестное имя — пустую строку. window.providerMark(id) возвращает только статический разрешённый SVG или локальный Antigravity PNG. Нейтральный Layers остаётся только fallback для неизвестного id, а не знаком Ollama. Пользовательские строки не интерполируются в SVG. claude/claude-code означают Claude Code; qwen/qwen-code и kimi/kimi-code — алиасы. Скриптов, event attributes, foreignObject и внешних ссылок в активных SVG нет.

Native assets сохраняют MIT-уведомление репозитория в LICENSE-IDE-ASSETS.txt. LobeHub MIT не передаёт права на названия и торговые знаки провайдеров. Старые монохромные копии в assets/providers оставлены как provenance ранней версии и текущим renderer не выбираются. Точные active sources и SHA256 — assets/icon-sources.json.

Fullscreen toolbar: `icon("expand")` использует точный FullScreenIcon — четыре разомкнутых угла экрана — вместо жеста Maximize01Icon. Источник: установленный @hugeicons/core-free-icons4.2.3, `dist/cjs/FullScreenIcon.js`; абсолютный package/source path записан в assets/icon-sources.json. Nodes и stroke-атрибуты перенесены без изменения, лицензия Hugeicons уже приложена.
