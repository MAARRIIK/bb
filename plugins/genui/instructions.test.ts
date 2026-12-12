import { expect, it } from "vitest";
import { examplesReport } from "./examples";
import {
  AGENT_INSTRUCTIONS, AGENT_INSTRUCTIONS_WEB_OFF, CODE_WORK_INSTRUCTIONS,
  CODE_WORK_SUMMARY, UI_QUICK_REFERENCE, UI_REFERENCE, UI_REFERENCE_MORE,
} from "./instructions";

it("keeps the chat prompt compact with either web setting", () => {
  for (const rules of [AGENT_INSTRUCTIONS, AGENT_INSTRUCTIONS_WEB_OFF]) {
    const sections = [UI_QUICK_REFERENCE, CODE_WORK_SUMMARY, rules];
    for (const section of sections) expect(section.length).toBeLessThanOrEqual(4096);
    const full = [UI_REFERENCE, UI_REFERENCE_MORE, CODE_WORK_INSTRUCTIONS, rules].join("\n\n");
    expect(sections.join("\n\n").length).toBeLessThan(full.length * 0.5);
    expect(UI_QUICK_REFERENCE).toContain("ui_examples");
    expect(UI_QUICK_REFERENCE).toContain("Load(");
    expect(CODE_WORK_SUMMARY).toContain("never paste");
  }
});

it("provides complete guides only on request", async () => {
  expect(await examplesReport(["reference"])).toEqual({ ok: true, text: UI_REFERENCE + "\n\n" + UI_REFERENCE_MORE });
  expect(await examplesReport(["code-work"])).toEqual({ ok: true, text: CODE_WORK_INSTRUCTIONS });
});

it("keeps normal examples scoped and reports invalid names", async () => {
  const result = await examplesReport(["Table"]);
  expect(result.ok).toBe(true);
  expect(result.text).toContain("Table(");
  expect(result.text).not.toContain(UI_REFERENCE_MORE);
  expect((await examplesReport(["reference", "unknown"])).ok).toBe(false);
});
