import { expect, it } from "vitest";
import { arrangeModelMenu, changeModelMenu } from "./model-menu-preference";

it("keeps the selected hidden model and preserves verified options while favoring visible favorites", () => {
  const options = [
    { value: "selected", disabled: true },
    { value: "hidden" },
    { value: "plain" },
    { value: "favorite" },
  ];
  const preferences = [
    {
      providerId: "codex",
      modelId: "selected",
      visible: false,
      favorite: false,
    },
    { providerId: "codex", modelId: "hidden", visible: false, favorite: false },
    { providerId: "codex", modelId: "favorite", visible: true, favorite: true },
    { providerId: "other", modelId: "plain", visible: false, favorite: false },
  ];
  const result = arrangeModelMenu(options, preferences, "codex", "selected");
  expect(result).toEqual([options[3], options[0], options[2]]);
  expect(result[1]).toBe(options[0]);
  expect(options.map((option) => option.value)).toEqual([
    "selected",
    "hidden",
    "plain",
    "favorite",
  ]);
});

it("updates the provider/model pair without affecting another provider and removes restored defaults", () => {
  const initial = [
    { providerId: "other", modelId: "same", visible: false, favorite: true },
  ];
  const hidden = changeModelMenu(initial, "codex", "same", { visible: false });
  const favorite = changeModelMenu(hidden, "codex", "same", { favorite: true });
  expect(favorite).toEqual([
    initial[0],
    { providerId: "codex", modelId: "same", visible: false, favorite: true },
  ]);
  expect(
    changeModelMenu(favorite, "codex", "same", {
      visible: true,
      favorite: false,
    }),
  ).toEqual(initial);
});

it("shares visibility across Antigravity profiles without sharing the catalog", () => {
  const prefs = changeModelMenu([], "acp-agy-isolated-personal", "shared", {
    visible: false,
  });
  expect(prefs[0]?.providerId).toBe("acp-antigravity-acp");
  const options = [{ value: "shared" }, { value: "work-only" }];
  expect(arrangeModelMenu(options, prefs, "acp-agy-isolated-work", "")).toEqual(
    [{ value: "work-only" }],
  );
  expect(arrangeModelMenu(options, prefs, "acp-antigravity-acp", "")).toEqual([
    { value: "work-only" },
  ]);
  expect(arrangeModelMenu(options, prefs, "other", "")).toEqual(options);
});
