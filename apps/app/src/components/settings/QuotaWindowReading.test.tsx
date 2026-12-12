// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { quotaSnapshotSchema } from "@bb/domain";
import {
  QuotaPeriodReading,
  QuotaWindowReading,
  selectCurrentCliQuota,
} from "./QuotaWindowReading";

afterEach(cleanup);
it("keeps per-model windows out of the account total and recognizes a duration-only week", async () => {
  const source = snapshot();
  const week = source.windows[0]!;
  const model = { ...week, model: "one", usedPercent: 7 };
  const show = (windows: typeof source.windows) => (
    <QuotaPeriodReading
      snapshot={{ ...source, windows }}
      period="weekly"
      now={Date.now()}
      available
      ru
    />
  );
  const view = render(show([model]));
  expect(screen.getByText("По моделям")).toBeTruthy();
  expect(screen.queryByText(/93%/)).toBeNull();
  screen.getByText("По моделям").click();
  expect(await screen.findByText("≈ 93%")).toBeTruthy();
  expect(screen.getByText("one")).toBeTruthy();
  view.rerender(show([model, { ...week, kind: "unknown" }]));
  expect(screen.getByText("≈ 6%")).toBeTruthy();
  view.rerender(show([week, { ...week, id: "another" }]));
  expect(screen.getByText("Несколько лимитов")).toBeTruthy();
  view.rerender(show([{ ...week, kind: "custom", durationSeconds: 600 }]));
  expect(screen.getByText("Период не указан")).toBeTruthy();
});

function snapshot(machineId = "host-a", providerId = "codex") {
  const now = Date.now();
  return quotaSnapshotSchema.parse({
    schemaVersion: 1,
    snapshotId: "a".repeat(64),
    target: {
      machineId,
      providerId,
      pluginId: "provider-codex",
      resourceId: "native-cli",
      accountKey: "account-a",
    },
    label: "Current CLI",
    sourceLabel: "Codex",
    quotaOwnerKey: "account-a",
    observedAt: now,
    status: "observed",
    refreshSupported: false,
    refreshError: null,
    windows: [
      {
        id: "weekly",
        kind: "weekly",
        model: null,
        durationSeconds: 604800,
        state: "known",
        usedPercent: 94,
        utilizationPrecision: "approximate",
        observedAt: now,
        utilizationObservedAt: null,
        utilizationSource: "legacy",
        measurementSource: "legacy",
        resetsAt: new Date(now + 3600000).toISOString(),
      },
    ],
  });
}

it("reads only one native source for the selected machine and provider", () => {
  const wanted = snapshot();
  const profile = {
    ...wanted,
    target: { ...wanted.target, resourceId: "work" },
  };
  const cli = {
    ...wanted,
    target: {
      ...wanted.target,
      resourceId: JSON.stringify(["host-a", "codex"]),
    },
  };
  expect(selectCurrentCliQuota([profile], "host-a", "codex")).toBeUndefined();
  expect(selectCurrentCliQuota([profile, cli], "host-a", "codex")).toBe(cli);
  expect(
    selectCurrentCliQuota(
      [snapshot("other-host"), snapshot("host-a", "other-provider"), wanted],
      "host-a",
      "codex",
    ),
  ).toBe(wanted);
  expect(
    selectCurrentCliQuota([snapshot("other-host")], "host-a", "codex"),
  ).toBeUndefined();
  expect(
    selectCurrentCliQuota([wanted, snapshot()], "host-a", "codex"),
  ).toBeUndefined();
});

it("shows an approximate weekly remainder and its reset from the saved source", () => {
  const value = snapshot();
  render(
    <QuotaWindowReading
      window={value.windows[0]}
      now={Date.now()}
      available
      ru
    />,
  );
  expect(screen.getByText("≈ 6%")).toBeTruthy();
  expect(screen.getByText(/^Сброс /)).toBeTruthy();
});

it("withholds old or unavailable amounts instead of attaching them to a current account", () => {
  const value = snapshot();
  render(
    <QuotaWindowReading
      window={value.windows[0]}
      now={Date.now() + 400000}
      available
      ru
    />,
  );
  expect(screen.queryByText("≈ 6%")).toBeNull();
  expect(screen.getByText("Данные устарели")).toBeTruthy();
});

it("never presents a failed refresh as a fresh current CLI quota", () => {
  render(
    <QuotaPeriodReading
      snapshot={{ ...snapshot(), refreshError: "provider failure" }}
      period="weekly"
      now={Date.now()}
      available
      ru
    />,
  );
  expect(screen.queryByText(/6%/)).toBeNull();
  expect(screen.getByText("Ошибка обновления")).toBeTruthy();
  expect(screen.queryByText(/provider failure/)).toBeNull();
});
