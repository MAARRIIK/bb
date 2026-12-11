import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, session } from "electron";
import type { WebProfileRef, WebProfileNativeRequest } from "@bb/domain";
import { webProfileNativeResultSchema } from "@bb/domain";
import { createWebConnectionProfiles } from "../../src/web-connection-profiles.js";
import { createDesktopBrowserViewManager } from "../../src/desktop-browser-view.js";
import { createDesktopBrowserBroker } from "../../src/desktop-browser-broker.js";
const config = JSON.parse(readFileSync(process.argv.at(-1)!, "utf8")) as {
  directory: string;
  url: string;
  phase: number;
  a: WebProfileRef;
  b: WebProfileRef;
};
app.setPath("userData", join(config.directory, "electron"));
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
async function wait(condition: () => boolean | Promise<boolean>) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw Error("Native WEB condition timed out");
}
async function main() {
  await app.whenReady();
  let profiles: ReturnType<typeof createWebConnectionProfiles>;
  let failCleanup = false;
  let pauseCleanup: Promise<void> | null = null;
  const manager = createDesktopBrowserViewManager({
    partition: "persist:unrelated-shared-browser",
    pagePreloadPath: null,
    dispatchAppCommand: () => {},
    focusHostWebContents: () => {},
    resolveAppCommand: () => null,
    resolveWebProfilePartition: (ref) => profiles.partitionFor(ref),
  });
  profiles = createWebConnectionProfiles({
    dataDir: config.directory,
    closeTabs: async (ref) => {
      if (pauseCleanup) {
        const paused = pauseCleanup;
        pauseCleanup = null;
        await paused;
      }
      if (failCleanup) {
        failCleanup = false;
        throw Error("injected cleanup failure");
      }
      await manager.closeWebProfileTabs(ref);
    },
    loginUrl: () => config.url,
    showWindow: false,
  });
  profiles.setServerOrigin("https://source.example");
  manager.setServerOrigin("https://source.example");
  const host = new BrowserWindow({ show: false, width: 900, height: 700 });
  await host.loadURL("about:blank");
  const broker = createDesktopBrowserBroker({
    manager,
    webProfiles: profiles,
    product: "WEB native QA",
  });
  broker.setServerOrigin("https://source.example");
  broker.setHostId("host-qa");
  broker.registerWindow(host);
  const instance = broker.listInstances()[0]!;
  const command = async (
    ref: WebProfileRef,
    operation: WebProfileNativeRequest["operation"],
    extra: Partial<WebProfileNativeRequest> = {},
  ) =>
    webProfileNativeResultSchema.parse(
      await broker.execute({
        ...ref,
        type: "desktop.browser.web_profile",
        instanceId: instance.instanceId,
        generation: instance.generation,
        providerId: "deepseek-web",
        operation,
        expiresAt: operation === "login" ? Date.now() + 60000 : null,
        nextStorageGeneration: null,
        ...extra,
      }),
    );
  const login = async (ref: WebProfileRef, label: string) => {
    const prior = new Set(BrowserWindow.getAllWindows().map((w) => w.id));
    const result = await command(ref, "login");
    assert.equal(result.authentication, "unverified");
    const window = BrowserWindow.getAllWindows().find((w) => !prior.has(w.id))!;
    await wait(
      () =>
        !window.webContents.isLoading() &&
        window.webContents.getURL().startsWith(config.url),
    );
    await wait(() =>
      window.webContents.executeJavaScript(
        'document.querySelector("input")?.getAttribute("autocomplete")==="off"',
      ),
    );
    assert.equal(
      await window.webContents.executeJavaScript(
        'document.cookie.includes("account=")',
      ),
      config.phase === 1 ? false : label === "A2" ? false : true,
    );
    await window.webContents.executeJavaScript(
      "document.cookie=" +
        JSON.stringify("account=" + label + "; path=/; max-age=3600") +
        ';localStorage.setItem("account",' +
        JSON.stringify(label) +
        ")",
    );
    await command(ref, "finish");
    assert.equal(window.isDestroyed(), true);
  };
  const model = async (ref: WebProfileRef, id: string) => {
    const tab = manager.createTab({
      hostWindow: host,
      tabId: "web-private:" + id,
      threadId: "profile-thread",
      url: config.url,
      viewport: { width: 800, height: 600 },
      webProfile: ref,
    });
    const page = manager
      .getAutomationTabs({
        hostWebContentsId: host.webContents.id,
        threadId: "profile-thread",
      })
      .find((candidate) => candidate.tabId === tab.tabId)!.webContents;
    await wait(() => !page.isLoading() && page.getURL().startsWith(config.url));
    const answer = await page.executeJavaScript(
      'fetch("/whoami").then(response=>response.text())',
    );
    const stored = await page.executeJavaScript(
      'localStorage.getItem("account")',
    );
    return { tab, page, answer, stored };
  };
  try {
    if (config.phase === 1) {
      await login(config.a, "A");
      await login(config.b, "B");
      const a = await model(config.a, "a"),
        b = await model(config.b, "b");
      assert.equal(a.answer, "A");
      assert.equal(b.answer, "B");
      assert.equal(a.stored, "A");
      assert.equal(b.stored, "B");
      assert.notEqual(a.page.session, b.page.session);
      assert.notEqual(
        a.page.session,
        session.fromPartition("persist:unrelated-shared-browser"),
      );
      await assert.rejects(
        broker.execute({
          instanceId: instance.instanceId,
          generation: instance.generation,
          type: "desktop.browser.acquire_control",
          threadId: "profile-thread",
          leaseId: "mixed",
          tabIds: [a.tab.tabId, b.tab.tabId],
          controllerLabel: "QA",
          expiresAt: Date.now() + 60000,
        }),
        /cross private WEB profiles/,
      );
      await a.page.session.cookies.flushStore();
      await b.page.session.cookies.flushStore();
      a.page.session.flushStorageData();
      b.page.session.flushStorageData();
      writeFileSync(
        join(config.directory, "phase1.json"),
        JSON.stringify({
          success: true,
          distinctPartitions: true,
          answers: [a.answer, b.answer],
          autofillDisabled: true,
          noAuthenticationClaim: true,
        }),
      );
    } else {
      const status = await command(config.a, "status");
      assert.equal(status.state, "unverified");
      assert.equal(status.windowOpen, false);
      assert.equal(BrowserWindow.getAllWindows().length, 1);
      let a = await model(config.a, "a-restart");
      const b = await model(config.b, "b-restart");
      assert.equal(a.answer, "A");
      assert.equal(b.answer, "B");
      assert.equal(a.stored, "A");
      assert.equal(b.stored, "B");
      let resume!: () => void;
      pauseCleanup = new Promise<void>((resolve) => (resume = resolve));
      const activeA = {
        ...config.a,
        sessionGeneration: 2,
        sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
      };
      const reopening = command(activeA, "login");
      await wait(() => {
        try {
          profiles.partitionFor(config.a);
          return false;
        } catch {
          return true;
        }
      });
      assert.throws(
        () =>
          manager.createTab({
            hostWindow: host,
            tabId: "web-private:late",
            threadId: "profile-thread",
            url: config.url,
            viewport: { width: 800, height: 600 },
            webProfile: config.a,
          }),
        /not available/,
      );
      resume();
      await reopening;
      await command(activeA, "finish");
      assert.equal((await command(activeA, "status")).state, "unverified");
      a = await model(activeA, "a-reauthed");
      assert.equal(a.answer, "A");
      const oldSession = a.page.session,
        otherSession = b.page.session,
        nextStorage = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const signedOut = await command(activeA, "logout", {
        nextStorageGeneration: nextStorage,
      });
      assert.equal(signedOut.state, "signed-out");
      assert.equal(a.page.isDestroyed(), true);
      assert.equal(b.page.isDestroyed(), false);
      assert.equal(
        (await oldSession.cookies.get({ url: config.url })).length,
        0,
      );
      assert.equal(
        await b.page.executeJavaScript(
          'fetch("/whoami").then(response=>response.text())',
        ),
        "B",
      );
      assert.throws(() => profiles.partitionFor(config.a), /not available/);
      await assert.rejects(command(config.a, "login"), /retired/);
      const b2 = {
        ...config.b,
        sessionGeneration: 2,
        sessionId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2",
      };
      await command(b2, "cancel");
      await assert.rejects(command(b2, "login"), /retired/);
      assert.equal(b.page.isDestroyed(), true);
      failCleanup = true;
      const nextB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3";
      await assert.rejects(
        command(b2, "logout", { nextStorageGeneration: nextB }),
        /injected cleanup failure/,
      );
      assert.ok(
        (await otherSession.cookies.get({ url: config.url })).length > 0,
      );
      const retried = await command(b2, "logout", {
        nextStorageGeneration: nextB,
      });
      assert.equal(retried.state, "signed-out");
      assert.equal(
        (await otherSession.cookies.get({ url: config.url })).length,
        0,
      );
      const a2 = {
        ...config.a,
        storageGeneration: nextStorage,
        sessionGeneration: 3,
        sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
      };
      const started = await command(a2, "login", {
        expiresAt: Date.now() + 300,
      });
      assert.equal(started.state, "manual-login");
      await wait(async () => {
        const observed = await command(a2, "status");
        return observed.state === "expired" && !observed.windowOpen;
      });
      await assert.rejects(command(a2, "finish"), /no longer active/);
      manager.attach({
        hostWindow: host,
        request: {
          tabId: "web-private:lost",
          threadId: "lost",
          url: config.url,
          bounds: { x: 0, y: 0, width: 800, height: 600 },
          visible: true,
        },
      });
      assert.equal(
        manager.getAutomationTabs({
          hostWebContentsId: host.webContents.id,
          threadId: "lost",
        }).length,
        0,
      );
      const namespace = createHash("sha256")
        .update("https://source.example")
        .digest("hex");
      const aFile = join(
        config.directory,
        "web-connections",
        namespace,
        config.a.profileId + ".json",
      );
      const bFile = join(
        config.directory,
        "web-connections",
        namespace,
        config.b.profileId + ".json",
      );
      const preserved = readFileSync(bFile, "utf8");
      writeFileSync(bFile, readFileSync(aFile, "utf8"));
      await assert.rejects(command(b2, "status"), /metadata identity mismatch/);
      writeFileSync(bFile, preserved);
      writeFileSync(
        join(config.directory, "phase2.json"),
        JSON.stringify({
          success: true,
          restartPreservedExactProfiles: true,
          answers: [a.answer, b.answer],
          logoutClearedOnlyA: true,
          lateLoginRejected: true,
          cancelBeforeLateLoginFenced: true,
          expiryClosedWindow: true,
          privateRestoreNoSharedFallback: true,
          loginGenerationFencedBeforeCleanup: true,
          cleanupRetryConfirmed: true,
          metadataMismatchRejected: true,
        }),
      );
    }
  } finally {
    broker.dispose();
    manager.destroyAll();
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed()) window.destroy();
  }
}
main().then(
  () => app.quit(),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
