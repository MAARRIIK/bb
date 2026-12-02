# Инструменты для лендингов

Справочник для выбора источников и проверки результата. Звёзды получены через GitHub API 1 декабря 2026 UTC (2 декабря в Москве); они относятся ко всему репозиторию, меняются и не измеряют качество, установки или популярность отдельного навыка/MCP.

## Маршруты

- **Новый лендинг:** определить оффер и действие по MengTo, выбрать визуальное направление по Anthropic или Taste, затем проверить страницу в браузере.
- **Существующий интерфейс:** изучить актуальный экран по Impeccable, искать подходящие компоненты через 21st или shadcn, проверить мобильный вид и клавиатуру.
- **Движение и отладка:** использовать GSAP React при выбранном GSAP, проверять поведение в браузере, а при проблемах производительности изучать трассу Chrome DevTools.

## Навыки: проверены отдельные фрагменты SKILL.md

- [MengTo landing-page](https://github.com/MengTo/Skills/blob/main/agent-skills/web-design/landing-page/SKILL.md) — **8 833**, MIT. Структура и конверсия: до компоновки определить один оффер, аудиторию и главное действие.
- [Anthropic frontend-design](https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md) — **203 205**, Apache-2.0 для этого навыка; лицензии репозитория смешанные. Визуальное направление: выбрать один выразительный акцент и подчинить ему остальную композицию.
- [Taste Skill](https://github.com/Leonxlnx/taste-skill/blob/main/skills/taste-skill/SKILL.md) — **124 112**, MIT. Композиция и визуальная проверка: открыть результат в браузере и проверить отсутствие горизонтальной прокрутки.
- [Impeccable](https://github.com/pbakaus/impeccable/blob/main/.agents/skills/impeccable/SKILL.md) — **120 260**, Apache-2.0. Редизайн и полировка: перед правкой изучить действующий интерфейс и актуальные скриншоты или снимки тестов. Его launcher может скачать бинарный файл; не запускать автоматически.
- [GSAP Core](https://github.com/greensock/gsap-skills/blob/aed9cfd3277740755f6bfc1155c7aa645403b760/skills/gsap-core/SKILL.md) — **19 387** у того же набора. Для обычной HTML-страницы ограничить входной tween видимой группой, задать easing и stagger и снимать конфликтующее движение при быстром переключении. Правило reduced motion распространяется и на переход готовой галереи.
- [GSAP React](https://github.com/greensock/gsap-skills/blob/main/skills/gsap-react/SKILL.md) — **19 387**, MIT. Анимация React: ограничить область действия контейнером и очищать анимации при размонтировании через `useGSAP` или `gsap.context`.

## Найдены: проверены начало файла или путь

- [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill/blob/main/.claude/skills/ui-ux-pro-max/SKILL.md) — **156 909**, MIT. Каталог дизайн-решений; перед применением прочитать сам навык и подобрать рекомендации под задачу. Путь подтверждён, полный текст не проверен.
- [Vercel Web Design Guidelines](https://github.com/vercel-labs/agent-skills/blob/main/skills/web-design-guidelines/SKILL.md) — **35 310**, лицензия репозитория API не определена. Аудит UI: перед применением прочитать правила и проверить доступность конкретного экрана. Проверено начало файла.
- [Oil motion effect](https://github.com/oil-oil/oil-ui/blob/main/skills/oil-motion-effect/SKILL.md) — **4 176**, MIT. Движение: проверять ощущение анимации покадровыми снимками. Начало файла на китайском; скриптам нужны Node.js и браузер.
- [Extract design system](https://github.com/arvindrk/extract-design-system/blob/main/skills/extract-design-system/SKILL.md) — **355**, MIT. Токены: использовать публичный сайт как источник начальных значений и проверить права на использование. Проверено начало файла.
- [Superdesign](https://github.com/superdesigndev/superdesign-skill/blob/main/skills/superdesign/SKILL.md) — **1 106**, MIT. Варианты на внешнем canvas: сравнивать визуальные направления до реализации. Проверено начало файла; доступность сервиса не проверена.

## MCP для поиска и проверки

- [21st MCP](https://github.com/21st-dev/magic-mcp/blob/main/llms-install.md) — **6 711** у legacy-репозитория совместимости, не у размещённого сервера. Текущий 21st MCP размещён у сервиса и требует авторизацию; старый Magic MCP — совместимый прокси. Приём: найти пример компонента и изучить его перед адаптацией; генерация зависит от доступа аккаунта. Вызов `search` через подключение IDE вернул [3D Parallax Unfurling Gallery](https://21st.dev/@piyushxdev/components/3d-parallax-unfurling-gallery) и [Parallax Grid Scroll](https://21st.dev/@manuarora700/components/parallax-scroll) по запросу `parallax photo gallery`. Это кандидаты из поиска. Их код и движение требуют отдельной проверки перед внедрением.
- [Playwright MCP](https://github.com/microsoft/playwright-mcp) — **40 392**. Проверка сценариев: открыть страницу на мобильной ширине и пройти основное действие.
- [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/docs/tool-reference.md) — **60 080**. Диагностика браузера: записать трассу при заметных рывках анимации и изучить тяжёлые задачи.
- [Figma MCP](https://github.com/figma/mcp-server-guide) — **2 252** у репозитория руководства, не сервера. Контекст макета: запросить данные выбранного узла перед реализацией; нужен доступ к Figma.
- [shadcn MCP](https://github.com/shadcn-ui/ui/blob/main/apps/v4/content/docs/%28root%29/mcp.mdx) — **129 665** у всего shadcn/ui. Поиск компонентов: найти подходящий элемент в реестре и изучить его перед включением в проект.
- [Framelink Figma Context MCP](https://github.com/GLips/Figma-Context-MCP) — **16 359**. Сторонний вариант для Figma: получить данные макета и ассеты выбранного узла; требуется доступ к данным Figma.

## Объёмная сцена как у Kora

У [CloudAI-X/threejs-skills](https://github.com/CloudAI-X/threejs-skills) **4 639** звёзд. По фрагментам [Three.js Performance](https://github.com/CloudAI-X/threejs-skills/blob/main/skills/threejs-performance/SKILL.md) и [React Three Fiber](https://github.com/CloudAI-X/threejs-skills/blob/main/skills/threejs-react-three-fiber/SKILL.md): сохраняй один Canvas при смене сцен, ограничивай DPR дорогого рендера, освобождай геометрию и материалы при завершении. Для преимущественно статичной сцены проверь рендеринг по запросу и обновление кадра при взаимодействии. Для прокрутки см. [официальный ScrollTrigger skill](https://github.com/greensock/gsap-skills/blob/main/skills/gsap-scrolltrigger/SKILL.md) из того же набора GSAP: пересчитывай позиции после изменения размеров контента, снимай триггеры при уходе со страницы.

[MCP for Blender](https://github.com/ahujasid/mcp-for-blender) (**36 641**, GPL-3.0) подходит, когда задаче требуется работа с объектами и материалами в Blender. Нужны запущенный Blender и его дополнение. Для выбора визуального референса достаточно публичного демо. Этот сервер исследован по документации.

## Границы и запуск

- [Storybook MCP](https://github.com/storybookjs/mcp) (**272**) и [Browserbase MCP](https://github.com/browserbase/mcp-server-browserbase) (**3 396**) исключены из активных маршрутов: репозитории архивированы.
- Выборка GitHub ограничена поисковыми запросами и указанными проектами; это не полный рейтинг. Для GitLab просмотрены первые пять результатов по пяти запросам о MCP, дизайне и браузере: популярный подходящий MCP не установлен. Для дизайн-навыков дополнительно проверены первые десять результатов по запросам `design skill`, `agent skills`, `frontend-design`, `ui design`, `landing page`: найден [cinematic-ui](https://gitlab.com/akseolabs-group/cinematic-ui) (1 звезда) и [frontend-design](https://gitlab.com/codex-tools/frontend-design) (0 звёзд, есть SKILL.md); оригинальность и качество не установлены. Поиск не доказывает отсутствие других проектов.
- Использовать уже доступные системные инструменты без дублирующих MCP. Внешний MCP открывать только под конкретную задачу через on-demand helper; связанные вызовы выполнять в одной сессии и закрывать её после работы. Не устанавливать навыки и не запускать скрипты или серверы только из-за присутствия в справочнике; сначала проверить требования, доступ и применимость.
