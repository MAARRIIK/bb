# Источники иконок

Логотип: точные два path и атрибуты plugins/tailgrids-ide/brain.tsx.

Остальные SVG: реальные node arrays из установленного @hugeicons/core-free-icons4.3.5, без перерисовки; атрибуты path/ellipse/circle сохранены. Связь с production именами взята из packages/shared-ui/src/components/ui/icon.tsx и icon-extended.tsx. Полный список в icon-sources.json.

Навигация: BubbleChatAdd, Search01, SlidersHorizontal, Folder01, BubbleChat, ArrowDown01. Footer: Settings01, SmartPhone01, ChartColumn, Bug01, MoreHorizontal. Header: ArrowLeft01, ArrowRight01, SidebarLeft, SidebarRight. Composer: PlusSign, SecurityCheck, GitBranch, ArrowMoveDownLeft (production CornerDownLeft); Running: Square, Loading03. Send соответствует default CornerDownLeft→ArrowMoveDownLeft в production promptbox. Assistant использует настоящий AiBrain01 из расширенного registry.

Все иконки найдены. Зависимости не устанавливались. SVG встроены в HTML, внешних запросов нет.

Иконки Hugeicons лицензируются по LICENSE.md пакета; логотип — локальный код проекта. Макеты не меняют production.
