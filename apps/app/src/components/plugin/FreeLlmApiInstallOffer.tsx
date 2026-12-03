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
      open={open}
      onOpenChange={(value) => {
        if (!value) onLater();
      }}
      srLabel={t.title}
      contentClassName="mx-auto max-w-lg"
    >
      <div className="space-y-4 p-6">
        <h2 className="text-lg font-semibold">{t.title}</h2>
        <p className="text-sm text-muted-foreground">{t.description}</p>
        <p className="text-sm text-muted-foreground">{t.disclosure}</p>
        <p className="text-xs text-muted-foreground">{t.review}</p>
        <div className="flex flex-wrap gap-2">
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
