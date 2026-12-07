// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WebProviderSetup } from "./WebProviderSetup";
const mocks = vi.hoisted(() => ({
  target: { hostId: "host", instanceId: "window", generation: "generation" },
  list: vi.fn(),
  getTarget: vi.fn(),
  destroy: vi.fn(),
  views: vi.fn(),
}));
vi.mock("@/lib/sdk", () => ({
  sdk: { experimental_desktopBrowsers: { listInstances: mocks.list } },
}));
vi.mock("@/lib/bb-desktop", () => ({
  getDesktopBrowserApi: () => ({ getTarget: mocks.getTarget }),
}));
vi.mock("@/lib/interface-language", () => ({
  useInterfaceTranslation: () => ({ t: (value: string) => value }),
}));
vi.mock(
  "@/components/secondary-panel/browserViewVisibilityCoordinator",
  () => ({ destroyPersistedBrowserView: mocks.destroy }),
);
vi.mock("@/components/secondary-panel/BrowserTabContent", () => ({
  BrowserTabContent: (props: unknown) => {
    mocks.views(props);
    return <div>Manual website view</div>;
  },
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function mount() {
  mocks.list.mockResolvedValue({
    instances: [{ ...mocks.target, label: "Selected AI IDE window" }],
  });
  mocks.getTarget.mockResolvedValue(mocks.target);
  return render(<WebProviderSetup hostId="host" hostConnected />);
}
async function select() {
  await screen.findByRole("option", { name: "Selected AI IDE window" });
  fireEvent.change(screen.getByLabelText("AI IDE window"), {
    target: { value: "window" },
  });
}
function open() {
  fireEvent.click(
    screen.getByRole("button", { name: "Qwen Web · Sign in on the website" }),
  );
}
it.each([
  ["Claude Web", "https://claude.ai/login"],
  ["Kimi Web", "https://www.kimi.com/"],
  ["Qwen Web", "https://chat.qwen.ai/auth"],
  ["DeepSeek Web", "https://chat.deepseek.com/sign_in"],
])(
  "opens only the explicitly selected window for manual %s setup",
  async (name, url) => {
    mount();
    await screen.findByRole("option", { name: "Selected AI IDE window" });
    for (const provider of [
      "Claude Web",
      "Kimi Web",
      "Qwen Web",
      "DeepSeek Web",
    ])
      expect(
        screen
          .getByRole("button", { name: provider + " · Sign in on the website" })
          .hasAttribute("disabled"),
      ).toBe(true);
    expect(mocks.getTarget).not.toHaveBeenCalled();
    await select();
    fireEvent.click(
      screen.getByRole("button", { name: name + " · Sign in on the website" }),
    );
    await screen.findByText("Manual website view");
    expect(mocks.list).toHaveBeenCalledWith({ hostId: "host" });
    const props = mocks.views.mock.calls.at(-1)?.[0];
    expect(props).toMatchObject({
      initialUrl: url,
      desktopTarget: mocks.target,
      environmentId: null,
      persistHistory: false,
      threadId: expect.stringMatching(/^web-setup:/),
      tabId: expect.stringMatching(/^browser:web-setup:/),
      onOpenInNewTab: null,
    });
    expect(props.tabId).toBe("browser:" + props.threadId);
    fireEvent.click(screen.getByRole("button", { name: "Finish web sign-in" }));
    await waitFor(() =>
      expect(mocks.destroy).toHaveBeenCalledWith(
        expect.objectContaining({ tabId: props.tabId }),
      ),
    );
    expect(screen.queryByText("Manual website view")).toBeNull();
    expect(screen.queryByText(/connected|verified successfully/i)).toBeNull();
  },
);
it.each(["hostId", "instanceId", "generation"] as const)(
  "refuses mismatched native %s without a fallback view",
  async (field) => {
    mount();
    await select();
    mocks.getTarget.mockResolvedValue({ ...mocks.target, [field]: "other" });
    open();
    await screen.findByRole("alert");
    expect(mocks.views).not.toHaveBeenCalled();
  },
);
it("handles an unavailable native window and a rejected target lookup without opening another window", async () => {
  mount();
  await select();
  mocks.getTarget.mockResolvedValue(null);
  open();
  await screen.findByRole("alert");
  expect(mocks.views).not.toHaveBeenCalled();
  mocks.getTarget.mockRejectedValue(new Error("unavailable"));
  open();
  await screen.findByText("Could not open the selected window.");
  expect(mocks.views).not.toHaveBeenCalled();
});
it.each(["button", "Escape"])(
  "cancels a pending open via %s and ignores its late completion",
  async (method) => {
    mount();
    await select();
    const pending = deferred<typeof mocks.target>();
    mocks.getTarget.mockReturnValue(pending.promise);
    open();
    const cancel = screen.getByRole("button", { name: "Cancel web sign-in" });
    if (method === "button") fireEvent.click(cancel);
    else fireEvent.keyDown(cancel, { key: "Escape" });
    await act(async () => pending.resolve(mocks.target));
    expect(mocks.views).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Cancel web sign-in" }),
    ).toBeNull();
  },
);
it("does not let a cancelled open overwrite a newer successful attempt", async () => {
  mount();
  await select();
  const old = deferred<typeof mocks.target>();
  mocks.getTarget.mockReturnValueOnce(old.promise);
  open();
  fireEvent.click(screen.getByRole("button", { name: "Cancel web sign-in" }));
  open();
  await screen.findByText("Manual website view");
  const current = mocks.views.mock.calls.at(-1)?.[0];
  await act(async () => old.resolve(mocks.target));
  expect(mocks.views.mock.calls.at(-1)?.[0].tabId).toBe(current.tabId);
  expect(mocks.destroy).not.toHaveBeenCalled();
});
it("ignores a pending target when the setup unmounts", async () => {
  const mounted = mount();
  await select();
  const pending = deferred<typeof mocks.target>();
  mocks.getTarget.mockReturnValue(pending.promise);
  open();
  mounted.unmount();
  await act(async () => pending.resolve(mocks.target));
  expect(mocks.views).not.toHaveBeenCalled();
  expect(mocks.destroy).not.toHaveBeenCalled();
});
it.each(["host", "disconnect"])(
  "invalidates a pending target on %s change",
  async (change) => {
    const mounted = mount();
    await select();
    const pending = deferred<typeof mocks.target>();
    mocks.getTarget.mockReturnValue(pending.promise);
    open();
    mocks.list.mockResolvedValue({ instances: [] });
    mounted.rerender(
      <WebProviderSetup
        hostId={change === "host" ? "next-host" : "host"}
        hostConnected={change !== "disconnect"}
      />,
    );
    await act(async () => pending.resolve(mocks.target));
    expect(mocks.views).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("option", { name: "Selected AI IDE window" }),
    ).toBeNull();
  },
);
it.each(["host", "disconnect", "unmount"])(
  "destroys only its exact active view on %s",
  async (change) => {
    const mounted = mount();
    await select();
    open();
    await screen.findByText("Manual website view");
    const tabId = mocks.views.mock.calls.at(-1)?.[0].tabId;
    mocks.list.mockResolvedValue({ instances: [] });
    if (change === "unmount") mounted.unmount();
    else
      mounted.rerender(
        <WebProviderSetup
          hostId={change === "host" ? "next-host" : "host"}
          hostConnected={change !== "disconnect"}
        />,
      );
    await waitFor(() => expect(mocks.destroy).toHaveBeenCalledOnce());
    expect(mocks.destroy).toHaveBeenCalledWith(
      expect.objectContaining({ tabId }),
    );
  },
);
it("ignores a stale window list after the host changes", async () => {
  const old = deferred<{
    instances: (typeof mocks.target & { label: string })[];
  }>();
  mocks.list
    .mockReturnValueOnce(old.promise)
    .mockResolvedValue({ instances: [] });
  const mounted = render(<WebProviderSetup hostId="host" hostConnected />);
  mounted.rerender(<WebProviderSetup hostId="next-host" hostConnected />);
  await act(async () =>
    old.resolve({ instances: [{ ...mocks.target, label: "Stale window" }] }),
  );
  await screen.findByText("No AI IDE windows are available on this computer.");
  expect(screen.queryByRole("option", { name: "Stale window" })).toBeNull();
});
it("shows loading, failure, retry and an empty scoped window list without guessing a window", async () => {
  const pending = deferred<{ instances: [] }>();
  mocks.list.mockReturnValueOnce(pending.promise);
  render(<WebProviderSetup hostId="host" hostConnected />);
  expect(screen.getByText("Loading AI IDE windows…")).toBeTruthy();
  await act(async () => pending.reject(new Error("offline")));
  await screen.findByRole("alert");
  mocks.list.mockResolvedValue({
    instances: [{ ...mocks.target, hostId: "other", label: "Wrong host" }],
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("No AI IDE windows are available on this computer.");
  expect(screen.queryByRole("option", { name: "Wrong host" })).toBeNull();
  expect(mocks.getTarget).not.toHaveBeenCalled();
});
it.each([null, "host"])(
  "does not query or open windows on a disconnected computer %s",
  (hostId) => {
    render(<WebProviderSetup hostId={hostId} hostConnected={false} />);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.getTarget).not.toHaveBeenCalled();
    expect(
      screen.getByText("Connect the selected computer to set up WEB."),
    ).toBeTruthy();
  },
);

it("does not cancel a pending WEB open when Escape completes an input-method composition", async () => {
  mount();
  await select();
  const pending = deferred<typeof mocks.target>();
  mocks.getTarget.mockReturnValue(pending.promise);
  open();
  const cancel = screen.getByRole("button", { name: "Cancel web sign-in" });
  fireEvent.keyDown(cancel, { key: "Escape", isComposing: true, keyCode: 229 });
  expect(
    screen.getByRole("button", { name: "Cancel web sign-in" }),
  ).toBeTruthy();
  await act(async () => pending.resolve(mocks.target));
  await screen.findByText("Manual website view");
});
