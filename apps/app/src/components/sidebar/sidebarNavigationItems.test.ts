import { describe, expect, it } from "vitest";
import {
  createSidebarNavigationRows,
  getResourceNavigationRoutePath,
  resolveActiveSidebarNavigationItemId,
} from "./sidebarNavigationItems";

describe("workspace navigation routes", () => {
  it.each(["teams", "models", "usage", "diagnostics", "browser"] as const)(
    "keeps %s distinct and active after direct navigation",
    (page) => {
      const rows = createSidebarNavigationRows([]);
      const row = rows.find((row) => row.id === page)!;
      const pathname = getResourceNavigationRoutePath(row.action)!;
      expect(pathname).toBe(`/workspace/${page}`);
      expect(resolveActiveSidebarNavigationItemId({ rows, pathname })).toBe(
        `__bb__/${page}`,
      );
      expect(
        resolveActiveSidebarNavigationItemId({
          rows,
          pathname: `${pathname}-unknown`,
        }),
      ).toBeNull();
    },
  );

  it("rejects workspace destinations outside the supported pages", () => {
    expect(
      getResourceNavigationRoutePath({
        kind: "experimental_open-workspace",
        // @ts-expect-error exercising the untrusted plugin boundary
        page: "../../settings",
      }),
    ).toBeNull();
  });
});
