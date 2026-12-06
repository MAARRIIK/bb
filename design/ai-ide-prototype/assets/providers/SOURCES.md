# Источники дополнительных иконок

- `opencode-reviewed.svg` — точная копия `bb-extra-providers/plugins/provider-acp/icons/opencode.svg` из проверенной интеграции OpenCode/OpenRouter R2. Цвет и геометрия исходника сохранены.
- `openrouter-user.png` — изображение, присланное пользователем 6 декабря2026 (attachment `-2026-12-06-02.27.17-1796513239990-svc5rm.png`). `openrouter-user.svg` содержит исходный PNG как data image; SVG viewport убирает лишние поля в интерфейсе, пиксели изображения не перерисовываются. Это принятый знак OpenRouter для макета. `openrouter-reviewed.svg` сохранён как прежний исходник R2 и не является выбранной иконкой макета.
- `deepseek-color.svg` — [Lobe Icons, pinned source](https://raw.githubusercontent.com/lobehub/lobe-icons/5034719d101444e1e5931831bdc1a858c9111f8a/packages/static-svg/icons/deepseek-color.svg). MIT-лицензия сохранена в `LICENSE-LOBE-ICONS.txt`. Исходный SVG проверен: без scripts, event handlers и внешних references.
- WEB-иконки Claude/Kimi/Qwen используют уже присутствующие `claude-color.svg`, `kimi-color.svg`, `qwen-color.svg` того же набора брендов. Различие CLI/WEB задаётся названием и provider ID, а не выдуманной перекраской логотипа.

Чёрный фон пользовательского OpenRouter PNG убран при SVG-рендеринге через alpha color-key filter. Исходный PNG сохранён побайтно; форма и сглаживание знака взяты из него, а не сгенерированы заново. Прозрачные углы и цвет проверены в браузере на четырёх поверхностях.

В макете используются локальные assets, сетевой запрос за изображением при открытии страницы не нужен. Реальные авторизация/API из наличия логотипа не следуют.

