import { useState, type ReactNode } from "react";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import {
  PersistentResponsiveDrawerShell,
  useResponsiveDrawerRealization,
} from "@bb/shared-ui/responsive-overlay";
import { IdeHelper } from "@/components/settings/IdeHelper";
import { useInterfaceTranslation } from "@/lib/interface-language";
import "./workspace.css";

export function WorkspaceHeaderActions({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <WorkspaceHelperButton actions={children} />
    </>
  );
}

export function WorkspaceHelperButton({ actions }: { actions?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const { language, t } = useInterfaceTranslation();
  const label = language === "ru" ? "Помощник IDE" : "IDE helper";
  const { isContentRealized } = useResponsiveDrawerRealization({ open });
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <Icon name="MessageSquare" className="size-4" />
      </Button>
      <PersistentResponsiveDrawerShell
        open={open}
        onOpenChange={setOpen}
        srLabel={label}
        contentClassName="workspace-helper-panel"
      >
        <header className="workspace-helper-heading">
          <div
            className="workspace-helper-tabs"
            onClickCapture={(event) => {
              const button =
                event.target instanceof Element
                  ? event.target.closest("button")
                  : null;
              if (button && !button.disabled) setOpen(false);
            }}
          >
            {actions}
          </div>
          <Icon name="MessageSquare" className="size-4" aria-hidden="true" />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Close")}
            onClick={() => setOpen(false)}
          >
            <Icon name="X" />
          </Button>
        </header>
        <div className="workspace-helper-content">
          <h2>{label}</h2>
          {isContentRealized ? <IdeHelper workspace /> : null}
        </div>
      </PersistentResponsiveDrawerShell>
    </>
  );
}
