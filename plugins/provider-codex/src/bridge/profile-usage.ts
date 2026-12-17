import { z } from "zod";
const windowSchema = z
  .object({
    usedPercent: z.number().min(0).max(100),
    windowDurationMins: z.number().int().positive().nullish(),
    resetsAt: z.number().int().positive().max(253402300799).nullish(),
  })
  .nullish();
const usageSchema = z.object({
  primary: windowSchema,
  secondary: windowSchema,
});
export function profileUsageWindows(raw: unknown) {
  const reading = usageSchema.parse(raw);
  const windows: {
    kind: string;
    label: string;
    durationSeconds: number;
    usedPercent: number;
    resetsAt: string | null;
  }[] = [];
  for (const window of [reading.primary, reading.secondary]) {
    if (!window) continue;
    const minutes = window.windowDurationMins;
    if (minutes !== 300 && minutes !== 10080) continue;
    const kind = minutes === 300 ? "five-hour" : "weekly";
    if (windows.some((w) => w.kind === kind))
      throw Error("Ambiguous quota window");
    windows.push({
      kind,
      label: kind,
      durationSeconds: minutes * 60,
      usedPercent: window.usedPercent,
      resetsAt: window.resetsAt
        ? new Date(window.resetsAt * 1000).toISOString()
        : null,
    });
  }
  if (!windows.length) throw Error("Missing quota window");
  return windows;
}
