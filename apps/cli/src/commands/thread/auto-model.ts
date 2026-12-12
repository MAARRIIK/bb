import { autoSelectionSchema } from "@bb/domain";
import { CliUsageError } from "../../action.js";
export const autoHelp =
  "Codex Auto strategy: economy, balanced or quality. Uses Standard. Omit manual model, reasoning and speed.";
export function autoFields(strategy: string | undefined) {
  if (strategy === undefined) return {};
  const parsed = autoSelectionSchema.safeParse({ mode: "auto", strategy });
  if (!parsed.success)
    throw new CliUsageError({
      code: "invalid_value",
      message: autoHelp,
      hint: "--auto-strategy balanced",
    });
  return { modelSelection: parsed.data };
}
