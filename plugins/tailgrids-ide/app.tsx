import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_SidebarNavigationIcon as NavigationIcon,
  experimental_useInterfaceLanguage as useInterfaceLanguage,
  experimental_useSidebarNavigation as useSidebarNavigation,
  experimental_useSidebarNavigationSplit as useNavigationSplit,
  experimental_useSidebarThreads as useSidebarThreads,
  useComposer,
  type ExperimentalSidebarNavigationItem,
  type PluginHomepageSectionProps,
} from "@get-bb/plugin-sdk/app";
import "./app.css";
import { BrainIcon } from "./brain.js";

const COPY = {
  ru: {
    heading: "Что будем создавать?",
    subtitle:
      "Работайте с кодом, запускайте задачи и проверяйте результат в одном пространстве.",
    project: "Проект",
    projects: "Проекты",
    tools: "Инструменты",
    customize: "Настроить навигацию",
    newThread: "Новый диалог",
    search: "Поиск",
    quickActions: "Начать задачу",
    code: "Разобрать код",
    fix: "Исправить ошибку",
    test: "Написать тест",
    review: "Сделать ревью",
    prompts: {
      code: "Разбери архитектуру текущего проекта и объясни основные компоненты и связи между ними.",
      fix: "Помоги найти и исправить ошибку в текущем проекте. Начни с анализа доступного контекста и укажи, каких данных не хватает.",
      test: "Предложи и напиши тесты для выбранного кода. Сначала изучи существующие тесты и соглашения проекта.",
      review:
        "Проведи ревью текущих изменений: найди ошибки и возможные регрессии, укажи файлы и объясни последствия.",
    },
  },
  en: {
    heading: "What should we build?",
    subtitle:
      "Work with code, run tasks and review the result in one workspace.",
    project: "Project",
    projects: "Projects",
    tools: "Tools",
    customize: "Customize navigation",
    newThread: "New thread",
    search: "Search",
    quickActions: "Start a task",
    code: "Explore code",
    fix: "Fix a bug",
    test: "Write tests",
    review: "Review changes",
    prompts: {
      code: "Explore the current project's architecture and explain its main components and how they fit together.",
      fix: "Help find and fix a bug in the current project. Start with the available context and identify any missing information.",
      test: "Suggest and write tests for the selected code. First inspect the project's existing tests and conventions.",
      review:
        "Review the current changes for bugs and regressions. Point to the affected files and explain the impact.",
    },
  },
} as const;

export function Welcome({ projectId }: PluginHomepageSectionProps) {
  const copy = COPY[useInterfaceLanguage()];
  const composer = useComposer();
  const { projects } = useSidebarThreads();
  const selectedId =
    composer.scope.kind === "new-thread"
      ? (composer.selection?.projectId ?? composer.scope.projectId ?? projectId)
      : projectId;
  const project = projects.find((item) => item.id === selectedId);
  const actions = [
    { id: "code", icon: "Code" },
    { id: "fix", icon: "Bug" },
    { id: "test", icon: "CircleCheck" },
    { id: "review", icon: "GitPullRequest" },
  ] as const;

  if (composer.scope.kind !== "new-thread") return null;

  return (
    <>
      <div className="tg-hero">
        <h1>{copy.heading}</h1>
        <p>{copy.subtitle}</p>
        {project && !project.isPersonal ? (
          <div className="tg-project-context">
            <Icon name="Folder" className="tg-icon" aria-hidden />
            <span>
              {copy.project}: {project.name}
            </span>
          </div>
        ) : null}
      </div>
      <div
        className="tg-quick-actions"
        role="group"
        aria-label={copy.quickActions}
      >
        {actions.map(({ id, icon }) => (
          <button
            key={id}
            type="button"
            className="tg-quick-action"
            disabled={composer.isSubmitting}
            onClick={() => {
              composer.insert(copy.prompts[id], { at: "end", block: true });
              composer.focus();
            }}
          >
            <Icon name={icon} className="tg-icon" aria-hidden />
            {copy[id]}
          </button>
        ))}
      </div>
    </>
  );
}

function NavigationRow({ item }: { item: ExperimentalSidebarNavigationItem }) {
  const copy = COPY[useInterfaceLanguage()];
  const { activeItemId, actions } = useSidebarNavigation();
  const split = useNavigationSplit(item.id);
  const label =
    item.action.kind === "new-thread"
      ? copy.newThread
      : item.action.kind === "search-threads"
        ? copy.search
        : item.label;
  const accessibleLabel = [label, item.badge?.label, item.shortcut?.label]
    .filter(Boolean)
    .join(", ");

  return (
    <button
      type="button"
      className="tg-nav-item"
      data-tg-navigation-action={item.action.kind}
      aria-label={accessibleLabel}
      aria-current={item.id === activeItemId ? "page" : undefined}
      aria-keyshortcuts={item.shortcut?.ariaKeyShortcuts}
      aria-busy={item.isLoading || undefined}
      disabled={item.isDisabled || item.isLoading}
      {...split.splitProps}
      onClick={(event) => {
        actions.activate(item.id, {
          target: event.metaKey || event.ctrlKey ? "split" : "current",
        });
      }}
    >
      <NavigationIcon icon={item.icon} className="tg-icon" />
      <span className="tg-nav-label">{label}</span>
      {item.badge ? (
        <span className="tg-nav-badge" data-tone={item.badge.tone} aria-hidden>
          {item.badge.count !== undefined
            ? item.badge.count > 99
              ? "99+"
              : item.badge.count
            : (item.badge.text ?? "•")}
        </span>
      ) : item.shortcut ? (
        <span className="tg-shortcut">{item.shortcut.label}</span>
      ) : null}
    </button>
  );
}

export function WorkspaceNavigation() {
  const copy = COPY[useInterfaceLanguage()];
  const { items, actions } = useSidebarNavigation();
  const primary = items.filter(
    (item) =>
      item.isVisible &&
      (item.action.kind === "new-thread" ||
        item.action.kind === "search-threads"),
  );
  const secondary = items.filter((item) => !primary.includes(item));
  const attention = secondary.some(
    (item) =>
      item.badge &&
      (item.badge.tone === "warning" || item.badge.tone === "critical"),
  );

  return (
    <div className="tg-navigation">
      <div className="tg-brand" aria-label="AI IDE">
        <BrainIcon className="tg-brand-icon" />
        <span>
          AI <small>IDE</small>
        </span>
      </div>
      <div className="tg-primary-navigation">
        {primary.map((item) => (
          <NavigationRow key={item.id} item={item} />
        ))}
      </div>
      <details className="tg-tools">
        <summary>
          <Icon name="SlidersHorizontal" className="tg-icon" aria-hidden />
          <span>{copy.tools}</span>
          {attention ? (
            <span
              className="tg-attention"
              role="img"
              aria-label={secondary
                .flatMap((item) =>
                  item.badge?.label ? [item.badge.label] : [],
                )
                .join(", ")}
            >
              •
            </span>
          ) : null}
          <Icon
            name="ChevronDown"
            className="tg-icon tg-tools-chevron"
            aria-hidden
          />
        </summary>
        <div className="tg-tools-items">
          {secondary.map((item) => (
            <NavigationRow key={item.id} item={item} />
          ))}
          <button
            type="button"
            className="tg-nav-item"
            onClick={() => {
              actions.openCustomize();
            }}
          >
            <Icon name="Settings" className="tg-icon" aria-hidden />
            {copy.customize}
          </button>
        </div>
      </details>
      <div className="tg-section-label">{copy.projects}</div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_sidebarNavigation({
    id: "workspace",
    title: "TailGrids Workspace",
    description:
      "New thread, search and projects, with other destinations under Tools.",
    placement: "list",
    component: WorkspaceNavigation,
  });
  app.slots.homepageSection({
    id: "welcome",
    title: "Workspace",
    component: Welcome,
  });
});
