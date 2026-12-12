import { useLayoutEffect, useRef } from "react";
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
    workspace: "Рабочее пространство",
    tools: "Инструменты",
    customize: "Настроить навигацию",
    newThread: "Новый диалог",
    search: "Поиск",
  },
  en: {
    heading: "What should we build?",
    workspace: "Workspace",
    tools: "Tools",
    customize: "Customize navigation",
    newThread: "New thread",
    search: "Search",
  },
} as const;

export function Welcome({ projectId }: PluginHomepageSectionProps) {
  const language = useInterfaceLanguage();
  const copy = COPY[language];
  const composer = useComposer();
  const { projects } = useSidebarThreads();
  const selectedId =
    composer.scope.kind === "new-thread"
      ? (composer.selection?.projectId ?? composer.scope.projectId ?? projectId)
      : projectId;
  const project = projects.find((item) => item.id === selectedId);
  if (composer.scope.kind !== "new-thread") return null;
  return (
    <div className="tg-hero">
      <div className="tg-eyebrow">
        <span aria-hidden className="tg-workspace-dot" />
        {project && !project.isPersonal ? project.name : copy.newThread} /{" "}
        {language === "ru" ? "рабочее пространство" : "workspace"}
      </div>
      <h1>{copy.heading}</h1>
    </div>
  );
}

function NavigationRow({ item }: { item: ExperimentalSidebarNavigationItem }) {
  const language = useInterfaceLanguage();
  const copy = COPY[language];
  const { activeItemId, actions } = useSidebarNavigation();
  const split = useNavigationSplit(item.id);
  const label =
    item.action.kind === "new-thread"
      ? copy.newThread
      : item.action.kind === "search-threads"
        ? copy.search
        : item.action.kind === "experimental_open-workspace"
          ? (language === "ru"
              ? {
                  teams: "Команды",
                  models: "Модели и аккаунты",
                  usage: "Расход и лимиты",
                  diagnostics: "Диагностика",
                  browser: "Браузер",
                }
              : {
                  teams: "Teams",
                  models: "Models and accounts",
                  usage: "Usage and limits",
                  diagnostics: "Diagnostics",
                  browser: "Browser",
                })[item.action.page]
          : item.id === "__bb__/automations" && language === "ru"
            ? "Автоматизации"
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
      {item.id === "__bb__/teams" || item.id === "__bb__/diagnostics" ? (
        <Icon
          name={`tailgrids-ide/${item.id === "__bb__/teams" ? "team" : "diagnostics"}`}
          className="tg-icon"
          aria-hidden
        />
      ) : item.id === "__bb__/automations" ? (
        <Icon name="Clock" className="tg-icon" aria-hidden />
      ) : (
        <NavigationIcon icon={item.icon} className="tg-icon" />
      )}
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

function WorkspaceDestinations({
  items,
}: {
  items: ExperimentalSidebarNavigationItem[];
}) {
  const { activeItemId } = useSidebarNavigation();
  const group = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const target =
      group.current?.querySelector<HTMLButtonElement>(
        'button[aria-current="page"]',
      ) ?? null;
    const from = previous.current;
    previous.current = target;
    if (
      !from ||
      !target ||
      from === target ||
      !target.offsetWidth ||
      !from.offsetWidth ||
      !target.animate ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    const dy = from.offsetTop - target.offsetTop;
    const animation = target.animate(
      [
        { transform: "translateY(" + dy + "px)" },
        { transform: "translateY(0px)" },
      ],
      {
        duration: 160,
        easing: "cubic-bezier(.2,.8,.2,1)",
        pseudoElement: "::before",
      },
    );
    return () => animation.cancel();
  }, [activeItemId]);
  return (
    <div ref={group} className="tg-tools-items">
      {items.map((item) => (
        <NavigationRow key={item.id} item={item} />
      ))}
    </div>
  );
}

export function WorkspaceNavigation() {
  const language = useInterfaceLanguage();
  const copy = COPY[language];
  const { items, actions } = useSidebarNavigation();
  const primary = items.filter(
    (item) =>
      item.isVisible &&
      (item.action.kind === "new-thread" ||
        item.action.kind === "search-threads" ||
        item.action.kind === "experimental_open-workspace" ||
        item.id === "__bb__/automations"),
  );
  const order = [
    "__bb__/new-thread",
    "__bb__/search-threads",
    "__bb__/teams",
    "__bb__/models",
    "__bb__/automations",
    "__bb__/usage",
    "__bb__/diagnostics",
    "__bb__/browser",
  ];
  primary.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const quickActions = primary.filter(
    (item) =>
      item.action.kind === "new-thread" ||
      item.action.kind === "search-threads",
  );
  const destinations = primary.filter((item) => !quickActions.includes(item));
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
        {quickActions.map((item) => (
          <NavigationRow key={item.id} item={item} />
        ))}
      </div>
      {destinations.length > 0 ? (
        <details className="tg-tools tg-workspace">
          <summary aria-label={copy.workspace}>
            <Icon name="LayoutGrid" className="tg-icon" aria-hidden />
            <span>{copy.workspace}</span>
            <Icon
              name="ChevronDown"
              className="tg-icon tg-tools-chevron"
              aria-hidden
            />
          </summary>
          <WorkspaceDestinations items={destinations} />
        </details>
      ) : null}
      <details className="tg-tools">
        <summary>
          <Icon name="Layers" className="tg-icon" aria-hidden />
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
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_sidebarNavigation({
    id: "workspace",
    title: "TailGrids Workspace",
    description:
      "Workspace navigation with teams, models, automations, usage and diagnostics.",
    placement: "list",
    component: WorkspaceNavigation,
  });
  app.slots.homepageSection({
    id: "welcome",
    title: "Workspace",
    experimental_placement: "before-composer",
    component: Welcome,
  });
});
