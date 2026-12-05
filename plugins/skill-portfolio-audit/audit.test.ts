import { describe, expect, it } from "vitest";
import {
  auditCatalog,
  auditReportSchema,
  MAX_CANDIDATES,
  MAX_SKILLS,
} from "./audit.js";

const scope = {
  projectId: "project-fixture",
  environmentId: null,
  maxPairs: 5000,
};
const skill = (id: string, name: string, description: string | null) => ({
  id,
  name,
  description,
  filePath: `/fixture/skills/${id}/SKILL.md`,
  scope: "user",
  providers: ["codex"],
  pluginId: null,
});

describe("catalog metadata audit", () => {
  it("explains overlap candidates and preserves path/hash evidence without claiming duplication", () => {
    const report = auditCatalog(
      [
        skill(
          "alpha",
          "review-screen",
          "Review visual hierarchy typography spacing contrast",
        ),
        skill(
          "beta",
          "critique-screen",
          "Review visual hierarchy typography spacing states",
        ),
        skill("gamma", "sql-backup", "Restore PostgreSQL database snapshots"),
      ],
      scope,
    );
    expect(report.coverage).toMatchObject({
      totalPairs: 3,
      evaluatedPairs: 3,
      exhaustive: true,
    });
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatchObject({
      leftId: "alpha",
      rightId: "beta",
      classification: "candidate",
      reasons: ["description-token-overlap"],
      descriptionJaccard: 0.7143,
      sharedTokens: ["hierarchy", "review", "spacing", "typography", "visual"],
    });
    expect(report.inventory[0]).toMatchObject({
      filePath: "/fixture/skills/alpha/SKILL.md",
    });
    expect(report.inventory[0]!.metadataSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(auditReportSchema.safeParse(report).success).toBe(true);
  });

  it("retains distinct stages and unrelated descriptions without a speculative duplicate claim", () => {
    const report = auditCatalog(
      [
        skill(
          "collect",
          "collect-feedback",
          "Record user feedback decisions and owners",
        ),
        skill(
          "critic",
          "critique-screen",
          "Inspect visual hierarchy typography contrast",
        ),
        skill(
          "backup",
          "database-backup",
          "Restore PostgreSQL snapshots safely",
        ),
      ],
      scope,
    );
    expect(report.candidates).toEqual([]);
    expect(report.coverage.exhaustive).toBe(true);
    expect(report.limitations.join(" ")).toContain(
      "absent candidates do not prove",
    );
  });

  it("detects identical wording and ambiguous names across scopes, even with missing descriptions", () => {
    const report = auditCatalog(
      [
        skill("a", "Audit", null),
        { ...skill("b", "audit", null), scope: "project" },
        skill("c", "record-feedback", "Record UI feedback"),
        skill("d", "feedback-log", " Record  UI feedback "),
      ],
      scope,
    );
    expect(
      report.candidates.map((pair) => [
        pair.leftId,
        pair.rightId,
        pair.reasons,
      ]),
    ).toEqual([
      ["a", "b", ["same-invocation-name"]],
      ["c", "d", ["identical-description", "description-token-overlap"]],
    ]);
    expect(report.candidates[0]!.descriptionJaccard).toBe(0);
  });

  it("reports deterministic incomplete prefix coverage, including inventory-only mode", () => {
    const entries = [
      skill("a", "a", "Inspect visual hierarchy typography"),
      skill("b", "b", "Inspect visual hierarchy typography"),
      skill("c", "c", "Inspect visual hierarchy typography"),
    ];
    const report = auditCatalog(entries, { ...scope, maxPairs: 1 });
    expect(report.coverage).toMatchObject({
      totalPairs: 3,
      evaluatedPairs: 1,
      remainingPairs: 2,
      exhaustive: false,
    });
    expect(
      report.candidates.map((pair) => [pair.leftId, pair.rightId]),
    ).toEqual([["a", "b"]]);
    expect(auditCatalog(entries.reverse(), { ...scope, maxPairs: 1 })).toEqual(
      report,
    );
    const inventory = auditCatalog(entries, { ...scope, maxPairs: 0 });
    expect(inventory.inventory).toHaveLength(3);
    expect(inventory.coverage).toMatchObject({
      evaluatedPairs: 0,
      remainingPairs: 3,
      exhaustive: false,
    });
    expect(inventory.candidates).toEqual([]);
  });

  it("counts all evaluated matches when the candidate output is capped", () => {
    const entries = Array.from({ length: 22 }, (_, i) =>
      skill(String(i), "same", "Review the same screen"),
    );
    const report = auditCatalog(entries, scope);
    expect(report.candidates).toHaveLength(MAX_CANDIDATES);
    expect(report.coverage).toMatchObject({
      exhaustive: true,
      evaluatedPairs: 231,
      matchedPairs: 231,
      returnedCandidates: 200,
      candidatesTruncated: true,
    });
  });

  it("hashes selected metadata reproducibly and notices description changes", () => {
    const entry = skill("a", "review", "Review visual hierarchy");
    const one = auditCatalog(
      [{ ...entry, providers: ["codex", "claude-code", "codex"] }],
      scope,
    );
    const two = auditCatalog(
      [{ ...entry, providers: ["claude-code", "codex"] }],
      scope,
    );
    expect(one.snapshotSha256).toBe(two.snapshotSha256);
    expect(
      auditCatalog([{ ...entry, description: "Different trigger" }], scope)
        .snapshotSha256,
    ).not.toBe(one.snapshotSha256);
  });

  it("does not mistake generic stopwords or absent descriptions for overlap", () => {
    const report = auditCatalog(
      [
        skill("a", "a", "Use when you need to do this"),
        skill("b", "b", "Use this for the project"),
        skill("c", "c", null),
        skill("d", "d", null),
      ],
      scope,
    );
    expect(report.candidates).toEqual([]);
  });

  it("treats multilingual wording as lexical evidence only", () => {
    const report = auditCatalog(
      [
        skill("a", "a", "Проверка экрана: типографика контраст иерархия"),
        skill("b", "b", "Проверка экрана: типографика контраст композиция"),
      ],
      scope,
    );
    expect(report.candidates[0]!.sharedTokens).toEqual([
      "контраст",
      "проверка",
      "типографика",
      "экрана",
    ]);
    expect(report.limitations.join(" ")).toContain("no stemming, translation");
  });

  it.each([-1, 20001, 1.5, "5", NaN])(
    "rejects invalid pair budget %s",
    (maxPairs) => {
      expect(() => auditCatalog([], { ...scope, maxPairs })).toThrow();
    },
  );

  it("rejects malformed, oversized, duplicate identities and arbitrary-root input", () => {
    expect(() => auditCatalog("not a catalog", scope)).toThrow();
    expect(() => auditCatalog([{ name: "broken" }], scope)).toThrow();
    expect(() =>
      auditCatalog([skill("a", "a", null), skill("a", "b", null)], scope),
    ).toThrow("Duplicate catalog identity");
    expect(() => auditCatalog([], { ...scope, root: "/private" })).toThrow();
    expect(() => auditCatalog([], { ...scope, projectId: " " })).toThrow();
    expect(() =>
      auditCatalog(
        Array.from({ length: MAX_SKILLS + 1 }, (_, i) =>
          skill(String(i), "a", null),
        ),
        scope,
      ),
    ).toThrow();
    expect(() =>
      auditCatalog(
        [{ ...skill("a", "a", null), description: "x".repeat(1025) }],
        scope,
      ),
    ).toThrow();
  });

  it("makes empty and single-entry coverage explicit", () => {
    for (const entries of [[], [skill("a", "a", null)]]) {
      expect(auditCatalog(entries, scope).coverage).toMatchObject({
        totalPairs: 0,
        evaluatedPairs: 0,
        exhaustive: true,
      });
    }
  });
});
