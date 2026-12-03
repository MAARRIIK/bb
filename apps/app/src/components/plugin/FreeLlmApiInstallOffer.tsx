import { Button } from "@bb/shared-ui/button";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { freeLlmApiSetup } from "bb-plugin-provider-pi/src/freellmapi-setup";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";

export function FreeLlmApiInstallOffer({
  open,
  onLater,
  onNever,
  onSetup,
}: {
  open: boolean;
  onLater: () => void;
  onNever: () => void;
  onSetup: (prompt: string) => void;
}) {
  const language = useResolvedInterfaceLanguage();
  const t = freeLlmApiSetup(language);
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open={open}
      onOpenChange={(value) => {
        if (!value) onLater();
      }}
      srLabel={t.title}
      contentClassName="mx-auto max-w-lg"
    >
      <div
        data-testid="freellmapi-install-offer"
        className="flex min-h-0 flex-col"
      >
        <div className="min-h-0 space-y-4 overflow-y-auto p-6">
          <h2 className="text-lg font-semibold">{t.title}</h2>
          <p className="text-sm text-muted-foreground">{t.description}</p>
          <p className="text-sm text-muted-foreground">{t.disclosure}</p>
          <p className="text-xs text-muted-foreground">{t.review}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 border-t border-border px-6 py-4">
          <Button onClick={() => onSetup(t.prompt)}>{t.action}</Button>
          <Button variant="outline" onClick={onLater}>
            {t.skip}
          </Button>
          <Button variant="ghost" onClick={onNever}>
            {language === "ru" ? "Больше не предлагать" : "Don't offer again"}
          </Button>
        </div>
      </div>
    </PersistentResponsiveDrawerShell>
  );
}
