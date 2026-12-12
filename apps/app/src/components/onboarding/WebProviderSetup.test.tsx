// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  webProfileSchema,
  webProviderCatalog,
  type WebProfile,
} from "@bb/domain";
import { WebProviderSetup } from "./WebProviderSetup";
const mocks = vi.hoisted(() => ({
  profiles: vi.fn(),
  instances: vi.fn(),
  create: vi.fn(),
  action: vi.fn(),
  catalog: vi.fn(),
}));
vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_webConnections: {
      list: mocks.profiles,
      create: mocks.create,
      action: mocks.action,
      catalog: mocks.catalog,
    },
    experimental_desktopBrowsers: { listInstances: mocks.instances },
  },
}));
vi.mock("@/lib/interface-language", () => ({
  useResolvedInterfaceLanguage: () => "en",
}));
const target = {
  hostId: "host",
  instanceId: "window",
  generation: "generation",
  label: "Laptop window",
};
function profile(changes: Partial<WebProfile> = {}): WebProfile {
  return webProfileSchema.parse({
    id: "11111111-1111-4111-8111-111111111111",
    hostId: "host",
    providerId: "deepseek-web",
    label: "Account A",
    revision: 3,
    storageGeneration: "11111111-1111-4111-8111-111111111112",
    sessionGeneration: 1,
    sessionId: "11111111-1111-4111-8111-111111111113",
    state: "signed-out",
    target: null,
    expiresAt: null,
    pendingStorageGeneration: null,
    createdAt: 1,
    updatedAt: 2,
    ...changes,
  });
}
beforeEach(() => {
  mocks.catalog.mockResolvedValue({ providers: [...webProviderCatalog] });
  mocks.profiles.mockResolvedValue({ profiles: [profile()] });
  mocks.instances.mockResolvedValue({ instances: [target] });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const show = () => render(<WebProviderSetup hostId="host" hostConnected />);
it.each(webProviderCatalog)(
  "keeps $label sign-in isolated from other website profiles",
  async ({ id }) => {
    mocks.create.mockResolvedValue(
      profile({
        id: "33333333-3333-4333-8333-333333333333",
        providerId: id,
        label: "Work",
      }),
    );
    mocks.profiles.mockResolvedValue({
      profiles: [
        profile(),
        profile({
          id: "22222222-2222-4222-8222-222222222222",
          providerId: "claude-web",
          label: "Claude account",
        }),
      ],
    });
    render(<WebProviderSetup hostId="host" hostConnected providerId={id} />);
    await waitFor(() => expect(mocks.profiles).toHaveBeenCalled());
    expect(screen.queryByRole("button", { name: /^Select / })).toBeNull();
    await waitFor(() =>
      expect(
        screen
          .getByRole("textbox", { name: "Account profile name" })
          .hasAttribute("disabled"),
      ).toBe(false),
    );
    await waitFor(() =>
      expect(screen.queryByText("Account A") !== null).toBe(
        id === "deepseek-web",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByText("Claude account") !== null).toBe(
        id === "claude-web",
      ),
    );
    fireEvent.change(
      screen.getByRole("textbox", { name: "Account profile name" }),
      { target: { value: "Work" } },
    );
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.action).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Create private profile" }),
    );
    await waitFor(() =>
      expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
        hostId: "host",
        providerId: id,
        label: "Work",
      }),
    );
    expect(mocks.action).not.toHaveBeenCalled();
    await screen.findByText("Profile created. Sign in on the website.");
    const active = within(
      document.querySelector<HTMLElement>(".workspace-web-connect-active")!,
    );
    expect(
      active
        .getByRole("button", { name: "Start manual sign-in" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.keyDown(screen.getByRole("button", { name: "AI IDE window" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Laptop window" }),
    );
    expect(mocks.action).not.toHaveBeenCalled();
    fireEvent.click(
      active.getByRole("button", { name: "Start manual sign-in" }),
    );
    await waitFor(() =>
      expect(mocks.action).toHaveBeenCalledExactlyOnceWith({
        profileId: "33333333-3333-4333-8333-333333333333",
        expectedRevision: 3,
        operation: "login",
        target: {
          hostId: "host",
          instanceId: "window",
          generation: "generation",
        },
      }),
    );
  },
);
it("distinguishes all four website entries from actual adapter routing without starting auth or selecting an account", async () => {
  show();
  await screen.findByText("Account A · DeepSeek Web");
  for (const name of ["Claude Web", "Kimi Web", "Qwen Web"])
    expect(screen.getAllByText(name).length).toBeGreaterThan(0);
  expect(
    screen.getAllByText("Chat requires a private profile and manual sign-in."),
  ).toHaveLength(4);
  expect(
    screen.getByRole("button", { name: "AI IDE window" }).textContent,
  ).toContain("Choose a window explicitly");
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});
it("selects a WEB provider from its card and uses that choice only on explicit profile creation", async () => {
  show();
  await screen.findByText("Account A · DeepSeek Web");
  const card = screen.getByRole("button", { name: "Select Claude Web" });
  fireEvent.click(card);
  expect(card.getAttribute("aria-pressed")).toBe("true");
  expect(
    screen
      .getByRole("button", { name: "Select DeepSeek Web" })
      .getAttribute("aria-pressed"),
  ).toBe("false");
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.action).not.toHaveBeenCalled();
  fireEvent.change(
    screen.getByRole("textbox", { name: "Account profile name" }),
    { target: { value: "Personal" } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Create private profile" }),
  );
  await waitFor(() =>
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
      hostId: "host",
      providerId: "claude-web",
      label: "Personal",
    }),
  );
  expect(mocks.action).not.toHaveBeenCalled();
});
it("creates a named profile once for same-frame submits and does not start login implicitly", async () => {
  let finish!: (v: WebProfile) => void;
  const pending = new Promise<WebProfile>((r) => (finish = r));
  mocks.create.mockReturnValue(pending);
  show();
  await screen.findByText("Account A · DeepSeek Web");
  fireEvent.change(
    screen.getByRole("textbox", { name: "Account profile name" }),
    { target: { value: "Second account" } },
  );
  const create = screen.getByRole("button", { name: "Create private profile" });
  act(() => {
    fireEvent.click(create);
    fireEvent.click(create);
  });
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    hostId: "host",
    providerId: "deepseek-web",
    label: "Second account",
  });
  await act(async () => finish(profile({ label: "Second account" })));
  expect(mocks.action).not.toHaveBeenCalled();
});
it("pins explicit login and cancellation to the selected host/window and observed revision", async () => {
  let current = profile();
  mocks.profiles.mockImplementation(async () => ({ profiles: [current] }));
  mocks.action.mockImplementation(async (input) => {
    current = {
      ...current,
      revision: current.revision + 1,
      state: input.operation === "login" ? "manual-login" : "cancelled",
      target,
    };
    return current;
  });
  show();
  await screen.findByText("Account A · DeepSeek Web");
  expect(
    screen
      .getByRole("button", { name: "Start manual sign-in" })
      .hasAttribute("disabled"),
  ).toBe(true);
  fireEvent.keyDown(screen.getByRole("button", { name: "AI IDE window" }), {
    key: "Enter",
  });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Laptop window" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Start manual sign-in" }));
  await screen.findByText("manual-login");
  expect(mocks.action).toHaveBeenNthCalledWith(1, {
    profileId: current.id,
    expectedRevision: 3,
    operation: "login",
    target: { hostId: "host", instanceId: "window", generation: "generation" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
  await screen.findByText("cancelled");
  expect(mocks.action).toHaveBeenNthCalledWith(2, {
    profileId: current.id,
    expectedRevision: 4,
    operation: "cancel",
    target: null,
  });
  expect(
    screen.queryByRole("button", { name: "Finish manual sign-in" }),
  ).toBeNull();
});
it("keeps the logout confirmation revision when another client updates the profile", async () => {
  let current = profile({
    state: "unverified",
    target: {
      hostId: target.hostId,
      instanceId: target.instanceId,
      generation: target.generation,
    },
  });
  mocks.profiles.mockImplementation(async () => ({ profiles: [current] }));
  mocks.action.mockRejectedValue(new Error("WEB profile revision changed"));
  show();
  await screen.findByText("Account A · DeepSeek Web");
  fireEvent.click(
    screen.getByRole("button", { name: "Log out local WEB session" }),
  );
  expect(mocks.action).not.toHaveBeenCalled();
  current = { ...current, revision: 4, label: "Updated by another window" };
  fireEvent.click(screen.getByRole("button", { name: "Refresh WEB" }));
  await screen.findByText("Updated by another window · DeepSeek Web");
  fireEvent.click(screen.getByRole("button", { name: "Confirm local logout" }));
  await screen.findByRole("alert");
  expect(mocks.action).toHaveBeenCalledExactlyOnceWith({
    profileId: current.id,
    expectedRevision: 3,
    operation: "logout",
    target: null,
  });
});
it("ignores a late profile/window response after changing hosts", async () => {
  let resolve!: (value: { profiles: WebProfile[] }) => void;
  const old = new Promise<{ profiles: WebProfile[] }>((r) => (resolve = r));
  mocks.profiles.mockImplementation(({ hostId }) =>
    hostId === "host"
      ? old
      : Promise.resolve({
          profiles: [profile({ hostId: "host-b", label: "Account B" })],
        }),
  );
  mocks.instances.mockImplementation(async ({ hostId }) => ({
    instances: [{ ...target, hostId, instanceId: hostId + "-window" }],
  }));
  const mounted = show();
  mounted.rerender(<WebProviderSetup hostId="host-b" hostConnected />);
  await screen.findByText("Account B · DeepSeek Web");
  await act(async () => resolve({ profiles: [profile()] }));
  expect(screen.queryByText("Account A · DeepSeek Web")).toBeNull();
  fireEvent.keyDown(screen.getByRole("button", { name: "AI IDE window" }), {
    key: "Enter",
  });
  expect(
    await screen.findByRole("menuitem", { name: "Laptop window" }),
  ).toBeTruthy();
  expect(screen.getAllByRole("menuitem")).toHaveLength(2);
});
it("shows native status failure without retrying login or changing profiles", async () => {
  mocks.action.mockRejectedValue(new Error("Native owner unavailable"));
  show();
  await screen.findByText("Account A · DeepSeek Web");
  fireEvent.click(screen.getByRole("button", { name: "Session status" }));
  await screen.findByRole("alert");
  expect(mocks.action).toHaveBeenCalledExactlyOnceWith({
    profileId: profile().id,
    expectedRevision: 3,
    operation: "status",
    target: null,
  });
  expect(mocks.create).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(
      screen
        .getByRole("button", { name: "Session status" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
});

it("blocks profile creation after a failed window lookup and retries only the read", async () => {
  mocks.instances.mockRejectedValueOnce(new Error("HTTP 502: internal detail"));
  render(
    <WebProviderSetup hostId="host" hostConnected providerId="kimi-web" />,
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Could not load profiles",
  );
  expect(screen.queryByText(/HTTP 502/)).toBeNull();
  const field = screen.getByRole("textbox", { name: "Account profile name" });
  expect(field.hasAttribute("disabled")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(field.hasAttribute("disabled")).toBe(false));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(mocks.action).not.toHaveBeenCalled();
  expect(mocks.create).not.toHaveBeenCalled();
});

it("requires a fresh selection if the same window restarts", async () => {
  show();
  await screen.findByText("Account A · DeepSeek Web");
  const picker = screen.getByRole("button", { name: "AI IDE window" });
  fireEvent.keyDown(picker, { key: "Enter" });
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Laptop window" }),
  );
  expect(picker.textContent).toContain("Laptop window");
  mocks.instances.mockResolvedValueOnce({
    instances: [{ ...target, generation: "reopened" }],
  });
  fireEvent.click(screen.getByRole("button", { name: "Refresh WEB" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "AI IDE window" }).textContent,
    ).toContain("Choose a window explicitly"),
  );
  expect(mocks.action).not.toHaveBeenCalled();
});

it("explains an empty window list and keeps the draft until a target is explicitly selected", async () => {
  mocks.instances.mockResolvedValueOnce({ instances: [] });
  render(
    <WebProviderSetup hostId="host" hostConnected providerId="kimi-web" />,
  );
  expect(
    await screen.findByText(/No sign-in windows are available/),
  ).toBeTruthy();
  const field = screen.getByRole("textbox", { name: "Account profile name" });
  fireEvent.change(field, { target: { value: "work" } });
  const refresh = screen.getByRole("button", { name: "Refresh WEB" });
  const create = screen.getByRole("button", { name: "Create private profile" });
  expect(create.hasAttribute("disabled")).toBe(false);
  fireEvent.click(refresh);
  expect(create.hasAttribute("disabled")).toBe(true);
  await waitFor(() =>
    expect(screen.queryByText(/No sign-in windows are available/)).toBeNull(),
  );
  await waitFor(() => expect(create.hasAttribute("disabled")).toBe(false));
  expect((field as HTMLInputElement).value).toBe("work");
  expect(screen.getByText("Choose a window explicitly")).toBeTruthy();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.action).not.toHaveBeenCalled();
});

it.each(webProviderCatalog)(
  "opens the existing $label profile and finishes only its own manual login",
  async ({ id }) => {
    let current = profile({ providerId: id, label: "Primary" });
    mocks.profiles.mockImplementation(async () => ({ profiles: [current] }));
    mocks.action.mockImplementation(async (input) => {
      current = {
        ...current,
        revision: current.revision + 1,
        state: input.operation === "login" ? "manual-login" : "unverified",
        target,
      };
      return current;
    });
    render(<WebProviderSetup hostId="host" hostConnected providerId={id} />);
    await screen.findByText("Primary");
    const button = screen.getByRole("button", { name: "Start manual sign-in" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.keyDown(screen.getByRole("button", { name: "AI IDE window" }), {
      key: "Enter",
    });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Laptop window" }),
    );
    expect(mocks.action).not.toHaveBeenCalled();
    fireEvent.click(button);
    fireEvent.click(
      await screen.findByRole("button", { name: "Finish manual sign-in" }),
    );
    await screen.findByText(/Chat availability is checked/);
    expect(mocks.action).toHaveBeenNthCalledWith(1, {
      profileId: current.id,
      expectedRevision: 3,
      operation: "login",
      target: {
        hostId: "host",
        instanceId: "window",
        generation: "generation",
      },
    });
    expect(mocks.action).toHaveBeenNthCalledWith(2, {
      profileId: current.id,
      expectedRevision: 4,
      operation: "finish",
      target: null,
    });
    expect(mocks.create).not.toHaveBeenCalled();
  },
);
