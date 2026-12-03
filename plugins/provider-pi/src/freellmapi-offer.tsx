import { useState } from "react";
import {
  experimental_useInterfaceLanguage,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { freeLlmApiSetup } from "./freellmapi-setup.js";

export function FreeLlmApiOffer() {
  const navigate = useBbNavigate();
  const t = freeLlmApiSetup(experimental_useInterfaceLanguage());
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <section
      aria-label={t.title}
      className="space-y-3 rounded-lg border border-border p-4 text-sm"
    >
      <h3 className="font-medium">{t.title}</h3>
      <p className="text-muted-foreground">{t.description}</p>
      <p className="text-muted-foreground">{t.disclosure}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          onClick={() =>
            navigate.toCompose({ initialPrompt: t.prompt, focusPrompt: true })
          }
        >
          {t.action}
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => setDismissed(true)}
        >
          {t.skip}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t.review}</p>
    </section>
  );
}
