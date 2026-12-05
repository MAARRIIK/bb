import { createHash } from "node:crypto";
import { z } from "zod";

export const MAX_SKILLS = 1000;
export const MAX_PAIRS = 20000;
export const MAX_CANDIDATES = 200;

export const auditRequestSchema = z
  .object({
    projectId: z.string().trim().min(1).max(256),
    environmentId: z.string().trim().min(1).max(256).nullable().default(null),
    maxPairs: z.number().int().min(0).max(MAX_PAIRS).default(5000),
  })
  .strict();

const catalogEntrySchema = z.object({
  id: z.string().min(1).max(256),
  name: z.string().trim().min(1).max(256),
  description: z.string().max(1024).nullable(),
  filePath: z.string().min(1).max(4096),
  scope: z.string().min(1).max(128),
  providers: z.array(z.string().min(1).max(256)).max(32),
  pluginId: z.string().max(256).nullable(),
});

const inventoryEntrySchema = catalogEntrySchema.extend({
  metadataSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const candidateSchema = z.object({
  leftId: z.string(),
  rightId: z.string(),
  classification: z.literal("candidate"),
  reasons: z.array(
    z.enum([
      "same-invocation-name",
      "identical-description",
      "description-token-overlap",
    ]),
  ),
  sharedTokens: z.array(z.string()),
  descriptionJaccard: z.number().min(0).max(1),
  explanation: z.string(),
});

export const auditReportSchema = z.object({
  schemaVersion: z.literal(1),
  scope: z.object({
    projectId: z.string(),
    environmentId: z.string().nullable(),
  }),
  snapshotSha256: z.string(),
  inventory: z.array(inventoryEntrySchema).max(MAX_SKILLS),
  candidates: z.array(candidateSchema).max(MAX_CANDIDATES),
  coverage: z.object({
    catalogEntries: z.number(),
    totalPairs: z.number(),
    evaluatedPairs: z.number(),
    remainingPairs: z.number(),
    exhaustive: z.boolean(),
    matchedPairs: z.number(),
    returnedCandidates: z.number(),
    candidatesTruncated: z.boolean(),
    order: z.literal("filePath then id, code-point order; lexicographic pairs"),
  }),
  limitations: z.array(z.string()),
});

export type AuditRequest = z.infer<typeof auditRequestSchema>;
export type AuditReport = z.infer<typeof auditReportSchema>;

const stopwords = new Set(
  "a an and are as at be by for from in is it of on or the this to use when with you your как для или при это что навык используй".split(
    " ",
  ),
);

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function tokens(text: string): Set<string> {
  return new Set(
    (normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter(
      (token) => token.length >= 2 && !stopwords.has(token),
    ),
  );
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function auditCatalog(
  rawEntries: unknown,
  rawRequest: unknown,
): AuditReport {
  const request = auditRequestSchema.parse(rawRequest);
  const entries = z.array(catalogEntrySchema).max(MAX_SKILLS).parse(rawEntries);
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new Error("Duplicate catalog identity");
    ids.add(entry.id);
  }
  const inventory = entries
    .map((entry) => {
      const canonical = {
        ...entry,
        providers: [...new Set(entry.providers)].sort(compare),
      };
      return { ...canonical, metadataSha256: hash(canonical) };
    })
    .sort(
      (left, right) =>
        compare(left.filePath, right.filePath) || compare(left.id, right.id),
    );
  const features = inventory.map((entry) => tokens(entry.description ?? ""));
  const candidates: AuditReport["candidates"] = [];
  const totalPairs =
    inventory.length < 2 ? 0 : (inventory.length * (inventory.length - 1)) / 2;
  let evaluatedPairs = 0;
  let matchedPairs = 0;
  outer: for (let i = 0; i < inventory.length; i++) {
    for (let j = i + 1; j < inventory.length; j++) {
      if (evaluatedPairs >= request.maxPairs) break outer;
      evaluatedPairs++;
      const left = inventory[i]!;
      const right = inventory[j]!;
      const leftTokens = features[i]!;
      const rightTokens = features[j]!;
      const sharedTokens = [...leftTokens]
        .filter((token) => rightTokens.has(token))
        .sort(compare);
      const unionSize =
        leftTokens.size + rightTokens.size - sharedTokens.length;
      const score = unionSize === 0 ? 0 : sharedTokens.length / unionSize;
      const reasons: AuditReport["candidates"][number]["reasons"] = [];
      if (normalize(left.name) === normalize(right.name))
        reasons.push("same-invocation-name");
      const leftDescription = normalize(left.description ?? "");
      if (
        leftDescription &&
        leftDescription === normalize(right.description ?? "")
      )
        reasons.push("identical-description");
      if (sharedTokens.length >= 3 && score >= 0.5)
        reasons.push("description-token-overlap");
      if (reasons.length === 0) continue;
      matchedPairs++;
      if (candidates.length < MAX_CANDIDATES) {
        candidates.push({
          leftId: left.id,
          rightId: right.id,
          classification: "candidate",
          reasons,
          sharedTokens,
          descriptionJaccard: Math.round(score * 10000) / 10000,
          explanation: reasons.includes("same-invocation-name")
            ? "The same invocation name may make selection ambiguous; compare scope, inputs, outputs and workflow before deciding."
            : "Descriptions share wording that may overlap triggers; specialization or sequential stages may justify both skills.",
        });
      }
    }
  }
  return {
    schemaVersion: 1,
    scope: {
      projectId: request.projectId,
      environmentId: request.environmentId,
    },
    snapshotSha256: hash(inventory),
    inventory,
    candidates,
    coverage: {
      catalogEntries: inventory.length,
      totalPairs,
      evaluatedPairs,
      remainingPairs: totalPairs - evaluatedPairs,
      exhaustive: evaluatedPairs === totalPairs,
      matchedPairs,
      returnedCandidates: candidates.length,
      candidatesTruncated: matchedPairs > candidates.length,
      order: "filePath then id, code-point order; lexicographic pairs",
    },
    limitations: [
      "Only entries exposed by the existing SDK catalog for this project/environment are inventoried. Shadowed, disabled, unavailable or provider-only skills may be absent.",
      "Only names and descriptions are compared. No skill body, reference, script, secret file or arbitrary filesystem tree is read or executed by this plugin.",
      "SHA-256 values identify the selected catalog metadata, not source-file bytes or complete skill trees.",
      "Token overlap is a lexical heuristic with a small English/Russian stopword list, no stemming, translation or semantic evaluation. Candidates are not proven duplicates; absent candidates do not prove distinct behavior.",
      "The pair budget evaluates a deterministic prefix, not a representative sample. Exhaustive refers only to these metadata pairs. Candidate output has a separate cap.",
    ],
  };
}
