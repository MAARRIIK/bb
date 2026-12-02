import { z } from "zod";

export const DEFAULT_MAX_CONCURRENT_SUBAGENTS = 64;
export const maxConcurrentSubagentsSchema = z.number().int().min(1).max(256);
