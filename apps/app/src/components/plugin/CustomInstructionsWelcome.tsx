import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@bb/shared-ui/button";
import { PersistentResponsiveDrawerShell } from "@bb/shared-ui/responsive-overlay";
import { useNavigate } from "react-router-dom";
import { applyCustomInstructionsReview } from "@/hooks/cache-owners/plugin-cache-owner";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { getPluginDetailRoutePath } from "@/lib/route-paths";
import { sdk } from "@/lib/sdk";
import { instructionsReviewStateSchema } from "../../../../../plugins/custom-instructions/review-schema";

import { useCustomInstructionsReview } from "./use-custom-instructions-review";
const PLUGIN_ID = "custom-instructions";

export function CustomInstructionsWelcome() {
  const language = useResolvedInterfaceLanguage();
  const ru = language === "ru";
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { version, queryKey, review, open } = useCustomInstructionsReview();
  const [reminderChoice, setReminderChoice] = useState<boolean | null>(null);
  const state = review.data;
  const remind = reminderChoice ?? state?.remindOnUpdate ?? false;
  const acknowledge = useMutation({
    mutationFn: async () => {
      if (!version) throw new Error("IDE version is unavailable");
      return sdk.plugins.callRpc({
        pluginId: PLUGIN_ID,
        method: "review.acknowledge",
        input: { version, remindOnUpdate: remind },
        outputSchema: instructionsReviewStateSchema,
      });
    },
    onSuccess: (next) =>
      applyCustomInstructionsReview({ queryClient, queryKey, review: next }),
  });
  const close = () => {
    if (!acknowledge.isPending) acknowledge.mutate();
  };
  return (
    <PersistentResponsiveDrawerShell
      desktopCentered
      open={open}
      onOpenChange={(value) => {
        if (!value) close();
      }}
      srLabel={ru ? "Инструкции для помощников" : "Custom instructions"}
      contentClassName="mx-auto max-w-3xl"
    >
      <div
        data-testid="custom-instructions-welcome"
        className="flex min-h-0 flex-col gap-4 p-6"
      >
        <h2 className="shrink-0 text-lg font-semibold">
          {ru ? "Инструкции для помощников" : "Custom instructions"}
        </h2>
        <p className="shrink-0 text-sm text-muted-foreground">
          {ru
            ? "Эти правила добавляются к задачам всех помощников в этой IDE. Проверьте их: они определяют язык ответов, инструменты и порядок работы."
            : "These rules are added to every agent task in this IDE. Review the language, tools and workflow they specify."}
        </p>
        <pre className="min-h-0 max-h-[45dvh] overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border p-4 font-sans text-sm">
          {state?.instructions ||
            (ru
              ? "Дополнительные инструкции пока не заданы."
              : "No custom instructions have been set.")}
        </pre>
        <label className="flex shrink-0 items-start gap-2 text-sm">
          <input
            className="mt-0.5 shrink-0"
            type="checkbox"
            checked={remind}
            disabled={acknowledge.isPending}
            onChange={(event) => setReminderChoice(event.target.checked)}
          />
          {ru
            ? "Напоминать об этих инструкциях после обновления IDE"
            : "Remind me after IDE updates"}
        </label>
        {acknowledge.isError ? (
          <p role="alert" className="text-sm text-destructive">
            {ru
              ? "Не удалось сохранить выбор. Попробуйте ещё раз."
              : "Could not save your choice. Try again."}
          </p>
        ) : null}
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button disabled={acknowledge.isPending} onClick={close}>
            {ru ? "Понятно" : "Got it"}
          </Button>
          <Button
            variant="outline"
            disabled={acknowledge.isPending}
            onClick={() =>
              acknowledge.mutate(undefined, {
                onSuccess: () =>
                  void navigate(
                    getPluginDetailRoutePath({
                      pluginId: PLUGIN_ID,
                      view: "installed",
                    }),
                  ),
              })
            }
          >
            {ru ? "Редактировать инструкции" : "Edit instructions"}
          </Button>
        </div>
      </div>
    </PersistentResponsiveDrawerShell>
  );
}
