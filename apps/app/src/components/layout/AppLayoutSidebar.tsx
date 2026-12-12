import { useState, type MouseEvent as ReactMouseEvent } from "react";
import { AppSidebar } from "@/components/sidebar/AppSidebar";
import {
  sidebarNavigationPlacement,
  useResolvedSidebarNavigation,
} from "@/components/sidebar/sidebarNavigationProvider";
import { useSidebar } from "@/components/ui/sidebar.js";
import { useMobileRecentsThreadReveal } from "@/views/useMobileRecentsThreadReveal";
import type { RouteSidebar } from "./routeSidebar";

interface AppLayoutSidebarProps {
  routeSidebar: RouteSidebar | null;
  isSettingsActive: boolean;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  isResizing: boolean;
  settingsRoutePath: string;
  backToAppRoutePath: string | null;
}

export function AppLayoutSidebar({
  routeSidebar: requestedRouteSidebar,
  isSettingsActive,
  onResizeMouseDown,
  isResizing,
  settingsRoutePath,
  backToAppRoutePath,
}: AppLayoutSidebarProps) {
  useMobileRecentsThreadReveal();
  const navigation = useResolvedSidebarNavigation();
  const { open, isCompactViewport, isMobileSidebarClosing } = useSidebar();
  const routeSidebar =
    navigation.kind === "plugin" &&
    navigation.slot.pluginId === "tailgrids-ide" &&
    requestedRouteSidebar?.id === "settings" &&
    (isCompactViewport || !open)
      ? null
      : requestedRouteSidebar;
  const holdCurrentSidebar = isCompactViewport && isMobileSidebarClosing;
  const [lastVisible, setLastVisible] = useState({
    routeSidebar,
    backToAppRoutePath,
  });
  const lastVisibleRouteSidebarId = lastVisible.routeSidebar?.id;
  const routeSidebarId = routeSidebar?.id;
  if (
    !holdCurrentSidebar &&
    (lastVisibleRouteSidebarId !== routeSidebarId ||
      lastVisible.backToAppRoutePath !== backToAppRoutePath)
  ) {
    setLastVisible({ routeSidebar, backToAppRoutePath });
  }
  const rendered = holdCurrentSidebar
    ? lastVisible
    : { routeSidebar, backToAppRoutePath };
  const backTo =
    sidebarNavigationPlacement(navigation) === "list"
      ? rendered.backToAppRoutePath
      : null;

  return (
    <AppSidebar
      onResizeMouseDown={onResizeMouseDown}
      isResizing={isResizing}
      isBodyHidden={rendered.routeSidebar !== null}
      navigation={navigation}
      settingsRoutePath={settingsRoutePath}
      isSettingsActive={isSettingsActive}
      alternateBody={
        rendered.routeSidebar?.render({
          backTo,
          isResizing,
          onResizeMouseDown,
        }) ?? null
      }
    />
  );
}
