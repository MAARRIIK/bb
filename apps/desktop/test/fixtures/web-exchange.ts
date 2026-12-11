import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { app, BrowserWindow, session } from "electron";
import type { WebProfileRef, WebProfileNativeRequest } from "@bb/domain";
import { createWebConnectionProfiles } from "../../src/web-connection-profiles.js";
import { createDesktopBrowserViewManager } from "../../src/desktop-browser-view.js";
import { buildExchangeScript } from "../../../../plugins/provider-deepseek-web/src/browser-driver.js";
const config = JSON.parse(readFileSync(process.argv.at(-1)!, "utf8")) as {
  directory: string;
};
app.setPath("userData", join(config.directory, "electron"));
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
async function wait(condition: () => boolean | Promise<boolean>) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw Error("Native exchange condition timed out");
}
async function main() {
  await app.whenReady();
  let profiles: ReturnType<typeof createWebConnectionProfiles>;
  const manager = createDesktopBrowserViewManager({
    partition: "persist:unrelated-shared",
    pagePreloadPath: null,
    dispatchAppCommand: () => {},
    focusHostWebContents: () => {},
    resolveAppCommand: () => null,
    resolveWebProfilePartition: (ref) => profiles.partitionFor(ref),
  });
  profiles = createWebConnectionProfiles({
    dataDir: config.directory,
    closeTabs: (ref) => manager.closeWebProfileTabs(ref),
    loginUrl: () => "about:blank",
    showWindow: false,
  });
  profiles.setServerOrigin("https://source.example");
  manager.setServerOrigin("https://source.example");
  const host = new BrowserWindow({ show: false, width: 900, height: 700 });
  await host.loadURL("about:blank");
  const ref: WebProfileRef = {
    profileId: "44444444-4444-4444-8444-444444444441",
    storageGeneration: "44444444-4444-4444-8444-444444444442",
    sessionGeneration: 1,
    sessionId: "44444444-4444-4444-8444-444444444443",
  };
  const request = (
    operation: WebProfileNativeRequest["operation"],
  ): WebProfileNativeRequest => ({
    ...ref,
    providerId: "deepseek-web",
    operation,
    expiresAt: operation === "login" ? Date.now() + 60000 : null,
    nextStorageGeneration: null,
  });
  const sent: string[] = [];
  let networkRequests = 0;
  try {
    await profiles.execute(request("login"));
    await profiles.execute(request("finish"));
    const privateSession = session.fromPartition(profiles.partitionFor(ref));
    privateSession.protocol.handle("https", (request) => {
      networkRequests++;
      assert.equal(new URL(request.url).origin, "https://chat.deepseek.com");
      return new Response(
        '<!doctype html><meta charset="utf-8"><textarea id="chat-input"></textarea><button aria-label="Send" disabled>Send</button><main></main>',
        { headers: { "Content-Type": "text/html; charset=utf-8" } },
      );
    });
    const create = async (id: string) => {
      const tab = manager.createTab({
        hostWindow: host,
        tabId: id,
        threadId: "native-web-thread",
        url: "https://chat.deepseek.com/a/chat/s/controlled",
        viewport: { width: 800, height: 600 },
        webProfile: ref,
      });
      const page = manager
        .getAutomationTabs({
          hostWebContentsId: host.webContents.id,
          threadId: "native-web-thread",
        })
        .find((p) => p.tabId === tab.tabId)!.webContents;
      await wait(
        () =>
          !page.isLoading() &&
          page
            .getURL()
            .startsWith("https://chat.deepseek.com/a/chat/s/controlled"),
      );
      return { tab, page };
    };
    const { page } = await create("web-private:reply");
    const paragraph = "Длинный ответ ".repeat(4000);
    await page.executeJavaScript(
      `window.submissions=[];document.addEventListener("input",()=>document.querySelector("button").disabled=false);document.querySelector("button").onclick=()=>{const input=document.querySelector("textarea");window.submissions.push(input.value);input.value="";const send=document.querySelector("button");send.disabled=true;const stop=document.createElement("button");stop.setAttribute("aria-label","Stop generating");document.body.append(stop);setTimeout(()=>{const answer=document.createElement("div");answer.className="ds-assistant-message-main-content";const p=document.createElement("p");p.textContent=${JSON.stringify(paragraph)};const pre=document.createElement("pre");pre.textContent="  const value = 1;\\n    value++;";const thinking=document.createElement("div");thinking.className="ds-think-content";thinking.textContent="SECRET_THINKING";answer.append(p,pre,thinking);document.querySelector("main").append(answer);stop.remove();send.disabled=false;},100);};void 0;`,
    );
    const browser = {
      listPages: async () => [{ id: "exact" }],
      getPage: async () => ({
        evaluate: async (
          operation: (...args: never[]) => unknown,
          ...args: unknown[]
        ) =>
          page.executeJavaScript(
            "(" + operation.toString() + ")(..." + JSON.stringify(args) + ")",
          ),
      }),
    };
    const prompt = "one literal request\nsecond line <script>literal</script>";
    const reply = JSON.parse(
      await runInNewContext(buildExchangeScript(prompt, null, "text"), {
        browser,
        setTimeout,
        Date,
        URL,
      }),
    );
    assert.equal(reply.status, "reply");
    assert.equal(reply.reply.kind, "final");
    assert.equal(
      reply.reply.text,
      paragraph.trimEnd() + "\n\n  const value = 1;\n    value++;",
    );
    assert.equal(reply.reply.text.includes("SECRET_THINKING"), false);
    assert.deepEqual(await page.executeJavaScript("window.submissions"), [
      prompt,
    ]);
    sent.push(prompt);
    const closed = await create("web-private:closed");
    await closed.page.executeJavaScript(
      'window.submissions=[];document.addEventListener("input",()=>document.querySelector("button").disabled=false);document.querySelector("button").onclick=()=>{window.submissions.push(document.querySelector("textarea").value);document.querySelector("textarea").value="";document.querySelector("button").disabled=true;const stop=document.createElement("button");stop.setAttribute("aria-label","Stop generating");document.body.append(stop);};void 0;',
    );
    let destroyed = false;
    const brokenBrowser = {
      listPages: async () => [{ id: "exact" }],
      getPage: async () => ({
        evaluate: async (
          operation: (...args: never[]) => unknown,
          ...args: unknown[]
        ) => {
          if (closed.page.isDestroyed()) throw Error("Native tab closed");
          const result = await closed.page.executeJavaScript(
            "(" + operation.toString() + ")(..." + JSON.stringify(args) + ")",
          );
          const submissions: string[] =
            await closed.page.executeJavaScript("window.submissions");
          if (submissions.length && !destroyed) {
            sent.push(...submissions);
            manager.closeTab({
              hostWebContentsId: host.webContents.id,
              threadId: "native-web-thread",
              generation: manager
                .listTabs({
                  hostWebContentsId: host.webContents.id,
                  threadId: "native-web-thread",
                })
                .find((p) => p.tabId === closed.tab.tabId)!.generation,
              tabId: closed.tab.tabId,
            });
            await wait(() => closed.page.isDestroyed());
            destroyed = true;
          }
          return result;
        },
      }),
    };
    const failed = JSON.parse(
      await runInNewContext(
        buildExchangeScript("closed after send", null, "text"),
        { browser: brokenBrowser, setTimeout, Date, URL },
      ),
    );
    assert.equal(destroyed, true, JSON.stringify(failed));
    assert.equal(closed.page.isDestroyed(), true);
    assert.equal(failed.status, "blocked");
    assert.deepEqual(failed.diagnostic, {
      code: "browser_unavailable",
      sendOutcome: "unknown",
      automaticRetry: false,
    });
    assert.equal(sent.filter((p) => p === "closed after send").length, 1);
    writeFileSync(
      join(config.directory, "native-exchange.json"),
      JSON.stringify({
        success: true,
        controlledOrigin: true,
        liveVendor: false,
        requests: sent.length,
        responseCharacters: reply.reply.text.length,
        paragraphsAndPreformattedIndentation: true,
        thinkingExcluded: true,
        closedTabDestroyed: true,
        unknownSendOutcome: failed.diagnostic,
        networkRequests,
        privatePartition: true,
      }),
    );
  } finally {
    profiles.dispose();
    manager.destroyAll();
    for (const window of BrowserWindow.getAllWindows())
      if (!window.isDestroyed()) window.destroy();
  }
}
main().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
