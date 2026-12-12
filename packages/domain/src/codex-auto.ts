import { z } from "zod";
export const autoStrategies = ["economy", "balanced", "quality"] as const;
export type AutoStrategy = (typeof autoStrategies)[number];
export const autoSelectionSchema = z.strictObject({
  mode: z.literal("auto"),
  strategy: z.enum(autoStrategies),
});

export const autoPolicyVersion = 2;
export const autoDecisionSchema = z.object({
  strategy: z.enum(autoStrategies),
  policyVersion: z.union([z.literal(1), z.literal(2)]),
  taskClass: z.enum([
    "simple",
    "docs",
    "fix",
    "feature",
    "backend",
    "frontend",
    "design",
    "debug",
    "architecture",
    "refactor",
    "review",
    "system",
  ]),
  model: z.string().min(1),
  reasoningLevel: z.string().min(1),
  fallback: z.boolean(),
});
export type AutoDecision = z.infer<typeof autoDecisionSchema>;
export const codexTurnSelectionSchema = z.union([
  autoSelectionSchema.extend({
    taskClass: autoDecisionSchema.shape.taskClass.optional(),
  }),
  z.strictObject({
    mode: z.literal("once"),
    strategy: z.never().optional(),
    taskClass: z.never().optional(),
  }),
]);
export const autoLabels = {
  economy: ["Экономный", "Economical"],
  balanced: ["Сбалансированный", "Balanced"],
  quality: ["Максимальное качество", "Maximum quality"],
};
