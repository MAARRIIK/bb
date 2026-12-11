import {
  BrowserWindow,
  session,
  type WebPreferences,
  type WebContents,
} from "electron";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  chmodSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  webProfileNativeRequestSchema,
  webProfileNativeResultSchema,
  webProviderCatalog,
  type WebProfileRef,
  type WebProfileNativeRequest,
} from "@bb/domain";
const storedSchema = webProfileNativeResultSchema.extend({
  providerId: z.enum(["claude-web", "kimi-web", "qwen-web", "deepseek-web"]),
});
type Stored = z.infer<typeof storedSchema>;
const autocompleteScript = `(()=>{const apply=()=>{for(const element of document.querySelectorAll('input,form'))element.setAttribute('autocomplete','off');};apply();new MutationObserver(apply).observe(document.documentElement,{childList:true,subtree:true});})()`;
export function disableWebProfilePasswordAutofill(contents: WebContents) {
  contents.on("dom-ready", () => {
    void contents.executeJavaScript(autocompleteScript).catch(() => {});
  });
}
export function createWebConnectionProfiles(args: {
  dataDir: string;
  closeTabs: (
    ref: Pick<WebProfileRef, "profileId" | "storageGeneration">,
  ) => Promise<void>;
  loginUrl?: (providerId: Stored["providerId"]) => string;
  showWindow?: boolean;
}) {
  let origin: string | null = null;
  const windows = new Map<string, Set<BrowserWindow>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const queues = new Map<string, Promise<void>>();
  const hash = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  const scope = () => {
    if (origin === null)
      throw new Error("WEB profile server scope is unavailable");
    return origin;
  };
  const directory = () => join(args.dataDir, "web-connections", hash(scope()));
  const file = (id: string) => join(directory(), z.uuid().parse(id) + ".json");
  const key = (ref: Pick<WebProfileRef, "profileId" | "storageGeneration">) =>
    hash(scope() + ":" + ref.profileId + ":" + ref.storageGeneration);
  const partition = (
    ref: Pick<WebProfileRef, "profileId" | "storageGeneration">,
  ) => "persist:bb-web-" + key(ref);
  function read(id: string): Stored | null {
    try {
      const record = storedSchema.parse(
        JSON.parse(readFileSync(file(id), "utf8")),
      );
      if (record.profileId !== id)
        throw new Error("Native WEB profile metadata identity mismatch");
      return record;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return null;
      throw error;
    }
  }
  function save(value: Stored) {
    mkdirSync(directory(), { recursive: true, mode: 0o700 });
    chmodSync(directory(), 0o700);
    const target = file(value.profileId),
      temporary = target + "." + randomUUID() + ".tmp";
    writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
    renameSync(temporary, target);
  }
  function matches(a: WebProfileRef, b: WebProfileRef) {
    return (
      a.profileId === b.profileId &&
      a.storageGeneration === b.storageGeneration &&
      a.sessionGeneration === b.sessionGeneration &&
      a.sessionId === b.sessionId
    );
  }
  function updateCurrent(expected: Stored, changes: Partial<Stored>) {
    const current = read(expected.profileId);
    if (current && matches(current, expected)) {
      const next = { ...current, ...changes };
      save(next);
      return next;
    }
    return null;
  }
  async function closeWindows(
    ref: Pick<WebProfileRef, "profileId" | "storageGeneration">,
  ) {
    const id = key(ref),
      timer = timers.get(id);
    if (timer) clearTimeout(timer);
    timers.delete(id);
    const owned = [...(windows.get(id) ?? [])];
    windows.delete(id);
    await Promise.all(
      owned
        .filter((window) => !window.isDestroyed())
        .map(
          (window) =>
            new Promise<void>((resolve, reject) => {
              const contents = window.webContents;
              if (contents.isDestroyed()) {
                window.destroy();
                resolve();
                return;
              }
              const timeout = setTimeout(
                () =>
                  reject(new Error("Native WEB window cleanup not confirmed")),
                5000,
              );
              contents.once("destroyed", () => {
                clearTimeout(timeout);
                resolve();
              });
              window.destroy();
            }),
        ),
    );
  }
  function browserSession(
    ref: Pick<WebProfileRef, "profileId" | "storageGeneration">,
  ) {
    const value = session.fromPartition(partition(ref));
    const storage = value.getStoragePath();
    if (storage) {
      mkdirSync(storage, { recursive: true, mode: 0o700 });
      chmodSync(storage, 0o700);
    }
    value.setPermissionRequestHandler((_, __, callback) => callback(false));
    value.setPermissionCheckHandler(() => false);
    return value;
  }
  const safeUrl = (url: string) => {
    try {
      const u = new URL(url);
      return (
        u.protocol === "https:" ||
        (args.loginUrl !== undefined &&
          u.protocol === "http:" &&
          u.hostname === "127.0.0.1")
      );
    } catch {
      return false;
    }
  };
  function preferences(ref: WebProfileRef): WebPreferences {
    return {
      partition: partition(ref),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: false,
    };
  }
  function track(window: BrowserWindow, record: Stored) {
    const expectedOrigin = scope();
    const id = key(record),
      owned = windows.get(id) ?? new Set<BrowserWindow>();
    windows.set(id, owned);
    owned.add(window);
    window.webContents.on("will-navigate", (event, url) => {
      if (!safeUrl(url)) event.preventDefault();
    });
    disableWebProfilePasswordAutofill(window.webContents);
    window.webContents.setWindowOpenHandler(({ url }) =>
      safeUrl(url)
        ? {
            action: "allow",
            overrideBrowserWindowOptions: {
              show: false,
              webPreferences: preferences(record),
            },
          }
        : { action: "deny" },
    );
    window.webContents.on("did-create-window", (child) => {
      track(child, record);
      if (args.showWindow !== false) child.showInactive();
    });
    window.on("closed", () => {
      owned.delete(window);
      if (origin !== expectedOrigin) return;
      if (owned.size === 0) {
        const current = read(record.profileId);
        if (
          current &&
          matches(current, record) &&
          current.state === "manual-login"
        )
          updateCurrent(current, {
            state: "cancelled",
            windowOpen: false,
            expiresAt: null,
          });
      }
    });
  }
  function result(record: Stored) {
    let current = record;
    if (current.state === "manual-login" && !windows.get(key(record))?.size) {
      current = {
        ...record,
        state: "expired",
        windowOpen: false,
        expiresAt: null,
      };
      save(current);
    }
    const { providerId, ...snapshot } = current;
    return webProfileNativeResultSchema.parse({
      ...snapshot,
      windowOpen: (windows.get(key(current))?.size ?? 0) > 0,
    });
  }
  async function execute(raw: WebProfileNativeRequest, expectedOrigin: string) {
    const guard = () => {
      if (scope() !== expectedOrigin)
        throw new Error("WEB server scope changed during the operation");
    };
    guard();
    const request = webProfileNativeRequestSchema.parse(raw),
      previous = read(request.profileId);
    if (previous && previous.providerId !== request.providerId)
      throw new Error("WEB profile provider mismatch");
    if (
      request.operation === "logout" &&
      previous?.storageGeneration === request.nextStorageGeneration &&
      previous.state === "signed-out"
    ) {
      return result(previous);
    }
    if (
      previous &&
      previous.storageGeneration !== request.storageGeneration &&
      !(
        request.operation === "logout" &&
        previous.storageGeneration === request.nextStorageGeneration
      )
    )
      throw new Error("WEB profile storage generation was retired");
    if (previous && previous.sessionGeneration > request.sessionGeneration)
      throw new Error("WEB profile session generation is stale");
    if (
      previous &&
      previous.sessionGeneration === request.sessionGeneration &&
      previous.sessionId !== request.sessionId
    )
      throw new Error("WEB profile session identity mismatch");
    let record: Stored = previous ?? {
      profileId: request.profileId,
      storageGeneration: request.storageGeneration,
      sessionGeneration: request.sessionGeneration,
      sessionId: request.sessionId,
      providerId: request.providerId,
      state: "cancelled",
      authentication: "unverified",
      windowOpen: false,
      expiresAt: null,
    };
    record = storedSchema.parse(record);
    if (request.operation === "login") {
      if (
        request.expiresAt === null ||
        request.expiresAt <= Date.now() ||
        request.expiresAt > Date.now() + 15 * 60_000 + 1000
      )
        throw new Error("Invalid WEB manual sign-in expiry");
      if (
        previous &&
        request.sessionGeneration === previous.sessionGeneration
      ) {
        if (previous.state !== "manual-login")
          throw new Error(
            "This sign-in attempt is retired; start a new manual action",
          );
        return result(previous);
      }
      const live: Stored = {
        profileId: request.profileId,
        storageGeneration: request.storageGeneration,
        sessionGeneration: request.sessionGeneration,
        sessionId: request.sessionId,
        providerId: request.providerId,
        state: "manual-login",
        authentication: "unverified",
        windowOpen: true,
        expiresAt: request.expiresAt,
      };
      save(live);
      await closeWindows(record);
      guard();
      await args.closeTabs(record);
      guard();
      browserSession(live);
      const window = new BrowserWindow({
        title:
          webProviderCatalog.find((item) => item.id === request.providerId)
            ?.label ?? "WEB",
        show: false,
        width: 1050,
        height: 800,
        webPreferences: preferences(live),
      });
      track(window, live);
      const url =
        args.loginUrl?.(request.providerId) ??
        webProviderCatalog.find((item) => item.id === request.providerId)!
          .loginUrl;
      void window.loadURL(url).catch(async () => {
        if (origin !== expectedOrigin) return;
        const current = read(live.profileId);
        if (
          !current ||
          !matches(current, live) ||
          current.state !== "manual-login"
        )
          return;
        updateCurrent(live, {
          state: "expired",
          expiresAt: null,
          windowOpen: false,
        });
        await closeWindows(live);
      });
      if (args.showWindow !== false) window.showInactive();
      const timer = setTimeout(() => {
        if (origin !== expectedOrigin) return;
        const current = read(live.profileId);
        if (
          !current ||
          !matches(current, live) ||
          current.state !== "manual-login"
        )
          return;
        updateCurrent(live, {
          state: "expired",
          expiresAt: null,
          windowOpen: false,
        });
        void closeWindows(live);
      }, request.expiresAt - Date.now());
      timer.unref();
      timers.set(key(live), timer);
      return result(live);
    }
    if (request.operation === "logout") {
      if (previous === null && request.sessionGeneration > 0)
        throw new Error(
          "Original WEB profile owner metadata is unavailable; logout cleanup cannot be confirmed",
        );
      if (
        request.nextStorageGeneration === null ||
        request.nextStorageGeneration === request.storageGeneration
      )
        throw new Error("Logout requires a new storage generation");
      const next: Stored = {
        ...record,
        profileId: request.profileId,
        sessionId: request.sessionId,
        sessionGeneration: request.sessionGeneration,
        storageGeneration: request.nextStorageGeneration,
        state: "cleanup-required",
        expiresAt: null,
        windowOpen: false,
      };
      save(next);
      await closeWindows(request);
      guard();
      await args.closeTabs(request);
      guard();
      const old = browserSession(request);
      await old.closeAllConnections();
      guard();
      await old.clearData();
      guard();
      await old.clearCache();
      guard();
      old.flushStorageData();
      await old.cookies.flushStore();
      guard();
      save({ ...next, state: "signed-out" });
      return result({ ...next, state: "signed-out" });
    }
    if (previous && request.sessionGeneration !== previous.sessionGeneration) {
      if (request.operation !== "cancel")
        throw new Error("WEB session is not registered");
      record = {
        ...record,
        sessionId: request.sessionId,
        sessionGeneration: request.sessionGeneration,
        state: "cancelled",
        windowOpen: false,
        expiresAt: null,
      };
    }
    if (request.operation === "cancel") {
      const next: Stored = {
        ...record,
        profileId: request.profileId,
        storageGeneration: request.storageGeneration,
        sessionId: request.sessionId,
        sessionGeneration: request.sessionGeneration,
        state: "cancelled",
        windowOpen: false,
        expiresAt: null,
      };
      save(next);
      await closeWindows(request);
      guard();
      await args.closeTabs(request);
      guard();
      return result(next);
    }
    if (request.operation === "finish") {
      if (record.state !== "manual-login" || !windows.get(key(record))?.size)
        throw new Error("Manual sign-in window is no longer active");
      const next: Stored = {
        ...record,
        state: "unverified",
        expiresAt: null,
        windowOpen: false,
      };
      save(next);
      await closeWindows(next);
      guard();
      const value = browserSession(next);
      value.flushStorageData();
      await value.cookies.flushStore();
      guard();
      return result(next);
    }
    if (record.expiresAt !== null && record.expiresAt <= Date.now()) {
      updateCurrent(record, {
        state: "expired",
        windowOpen: false,
        expiresAt: null,
      });
      await closeWindows(record);
      guard();
      record = {
        ...record,
        state: "expired",
        expiresAt: null,
        windowOpen: false,
      };
    }
    return result(record);
  }
  return {
    setServerOrigin(value: string) {
      if (origin !== null && origin !== value) {
        for (const owned of windows.values())
          for (const w of owned) if (!w.isDestroyed()) w.destroy();
        for (const timer of timers.values()) clearTimeout(timer);
        windows.clear();
        timers.clear();
      }
      origin = new URL(value).origin;
    },
    partitionFor(ref: WebProfileRef) {
      const current = read(ref.profileId);
      if (!current || !matches(current, ref) || current.state !== "unverified")
        throw new Error(
          "Private WEB profile is not available; sign in manually",
        );
      return partition(ref);
    },
    execute(request: WebProfileNativeRequest) {
      const expectedOrigin = scope(),
        id = key(request),
        previous = queues.get(id) ?? Promise.resolve();
      const work = previous.then(() => execute(request, expectedOrigin));
      const tail = work.then(
        () => {},
        () => {},
      );
      queues.set(id, tail);
      void tail.then(() => {
        if (queues.get(id) === tail) queues.delete(id);
      });
      return work;
    },
    dispose() {
      for (const owned of windows.values())
        for (const w of owned) if (!w.isDestroyed()) w.destroy();
      for (const timer of timers.values()) clearTimeout(timer);
      windows.clear();
      timers.clear();
    },
  };
}
export type WebConnectionProfiles = ReturnType<
  typeof createWebConnectionProfiles
>;
