// @vitest-environment jsdom
import { StrictMode } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter, useLocation } from "react-router-dom";
import { useRequestedPanelBrowser } from "./useRequestedPanelBrowser";
import { appToast } from "@/components/ui/app-toast";

vi.mock("@/components/ui/app-toast", () => ({ appToast: { error: vi.fn() } }));

function Preview({
  open,
  focused = true,
}: {
  open: (() => void) | null;
  focused?: boolean;
}) {
  useRequestedPanelBrowser(open, focused);
  const location = useLocation();
  return <output>{location.search}</output>;
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("opens one blank browser through the shared owner without forwarding a URL", async () => {
  const open = vi.fn();
  render(
    <StrictMode>
      <MemoryRouter
        initialEntries={[
          "/?panel=browser&url=https%3A%2F%2Fexample.invalid&keep=1",
        ]}
      >
        <Preview open={open} />
      </MemoryRouter>
    </StrictMode>,
  );
  await waitFor(() => expect(open).toHaveBeenCalledOnce());
  expect(open).toHaveBeenCalledWith();
  expect(screen.getByRole("status").textContent).not.toContain("panel=");
  expect(screen.getByRole("status").textContent).toContain("keep=1");
  expect(appToast.error).not.toHaveBeenCalled();
});

it("does not consume another pane's request and reports unavailable native browser once", async () => {
  const view = render(
    <MemoryRouter initialEntries={["/?panel=browser"]}>
      <Preview open={null} focused={false} />
    </MemoryRouter>,
  );
  expect(screen.getByRole("status").textContent).toBe("?panel=browser");
  expect(appToast.error).not.toHaveBeenCalled();
  view.rerender(
    <MemoryRouter initialEntries={["/?panel=browser"]}>
      <Preview open={null} focused />
    </MemoryRouter>,
  );
  await waitFor(() => expect(appToast.error).toHaveBeenCalledOnce());
  expect(screen.getByRole("status").textContent).toBe("");
});

it("ignores arbitrary panel names", () => {
  const open = vi.fn();
  render(
    <MemoryRouter initialEntries={["/?panel=https://example.invalid"]}>
      <Preview open={open} />
    </MemoryRouter>,
  );
  expect(open).not.toHaveBeenCalled();
  expect(appToast.error).not.toHaveBeenCalled();
});
