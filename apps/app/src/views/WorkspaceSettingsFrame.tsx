import { useSidebar } from "@/components/ui/sidebar.js";
import { useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@bb/shared-ui/responsive-overlay";
import { PageShell } from "@/components/ui/page-shell";
import { SettingsSidebar } from "@/components/settings/SettingsSidebar";
import { useSettingsNavState } from "@/components/settings/settings-nav";
import { useResolvedSidebarNavigation } from "@/components/sidebar/sidebarNavigationProvider";
import { useInterfaceTranslation } from "@/lib/interface-language";
import "./workspace.css";

export function WorkspaceSettingsFrame({
  children,
  flush = false,
}: {
  children: ReactNode;
  flush?: boolean;
}) {
  const { t, language } = useInterfaceTranslation();
  const ru = language === "ru";
  const navigation = useResolvedSidebarNavigation();
  const { open: sidebarOpen, isCompactViewport } = useSidebar();
  const inlineNavigation = sidebarOpen && !isCompactViewport;
  const settings = useSettingsNavState();
  const location = useLocation();
  const workspace =
    navigation.kind === "plugin" &&
    navigation.slot.pluginId === "tailgrids-ide";
  const [navigationState, setNavigationState] = useState({
    key: location.key,
    open: false,
  });
  if (navigationState.key !== location.key)
    setNavigationState({ key: location.key, open: false });
  const open =
    workspace &&
    !inlineNavigation &&
    navigationState.key === location.key &&
    navigationState.open;
  const { isContentRealized } = useResponsiveDrawerRealization({ open });
  const section = settings.activePluginId
    ? settings.pluginEntries.find(
        (entry) => entry.id === settings.activePluginId,
      )?.label
    : settings.sections.find((entry) => entry.id === settings.activeSection)
        ?.label;
  if (!workspace)
    return flush ? (
      <>{children}</>
    ) : (
      <PageShell contentClassName="pt-4 md:pt-5">
        <div className="mx-auto w-full max-w-3xl space-y-10">{children}</div>
      </PageShell>
    );
  return (
    <PageShell
      scrollBehavior="static"
      maxWidthClassName="max-w-none"
      contentClassName="workspace-page-body"
    >
      <section
        data-workspace-settings=""
        data-flush={flush || undefined}
        className="w-full"
      >
        <header className="workspace-page-heading">
          <div>
            <h1 className="text-2xl">{t("Settings")}</h1>
            <p>
              {section
                ? t(section)
                : ru
                  ? "Оформление, поведение и данные IDE."
                  : "Appearance, behavior and IDE data."}
            </p>
          </div>
          {!inlineNavigation && (
            <Button
              type="button"
              className="workspace-outline"
              variant="outline"
              onClick={() =>
                setNavigationState({ key: location.key, open: true })
              }
            >
              <Icon name="Search" className="size-4" />
              {ru ? "Разделы и поиск" : "Sections and search"}
            </Button>
          )}
        </header>
        <div data-workspace-settings-content="" data-flush={flush || undefined}>
          {children}
        </div>
      </section>
      <PersistentResponsiveDrawerShell
        desktopCentered
        open={open}
        onOpenChange={(next) =>
          setNavigationState({ key: location.key, open: next })
        }
        srLabel={ru ? "Разделы настроек" : "Settings sections"}
        contentClassName="workspace-settings-navigation"
      >
        <div className="workspace-settings-navigation-body">
          <header>
            <h2>{ru ? "Разделы настроек" : "Settings sections"}</h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("Close")}
              onClick={() =>
                setNavigationState({ key: location.key, open: false })
              }
            >
              <Icon name="X" />
            </Button>
          </header>
          {isContentRealized && !inlineNavigation ? (
            <SettingsSidebar
              embedded
              backTo={null}
              isResizing={false}
              onResizeMouseDown={() => {}}
            />
          ) : null}
        </div>
      </PersistentResponsiveDrawerShell>
    </PageShell>
  );
}
