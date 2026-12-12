import { runInContext } from "node:vm";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { buildExchangeScript, buildInspectScript } from "./browser-driver.js";

function fixture(
  options: {
    url?: string;
    body?: string;
    answer?: string;
    answerHtml?: string;
    afterSendBody?: string;
    showGeneration?: boolean;
    iconControls?: boolean;
    instantReply?: boolean;
    echoRequest?: boolean;
    echoDelayReads?: number;
    pointerUnavailable?: boolean;
    hydrationReads?: number;
    navigationFailures?: number;
    getPageFailures?: number;
    clickResultLost?: boolean;
    virtualize?: boolean;
    chatUrlAtGenerationStart?: string;
    chatUrlAfterGeneration?: string;
  } = {},
) {
  const body =
    options.body ??
    '<textarea id="chat-input"></textarea><button aria-label="Send" disabled>Send</button>';
  const targetUrl = options.url ?? "https://chat.deepseek.com/a/chat/s/test";
  let hydrationReads = options.hydrationReads ?? 0;
  let navigationFailures = options.navigationFailures ?? 0;
  let getPageFailures = options.getPageFailures ?? 0;
  const dom = new JSDOM(hydrationReads > 0 ? "<main>Loading</main>" : body, {
    url: hydrationReads > 0 ? "about:blank" : targetUrl,
    runScripts: "outside-only",
  });
  const context = dom.getInternalVMContext();
  runInContext(
    "HTMLElement.prototype.getBoundingClientRect = function () { return {width:100,height:40}; }",
    context,
  );
  const document = dom.window.document;
  let replyMarkup: string | null = null;
  const submissions: string[] = [];
  const drafts: string[] = [];
  const writesBeforeReady: string[] = [];
  let pointerClicks = 0;
  document.addEventListener("input", () => {
    const draft = document.querySelector("textarea")?.value ?? "";
    drafts.push(draft);
    if (hydrationReads > 0 || navigationFailures > 0 || getPageFailures > 0)
      writesBeforeReady.push(draft);
    const send = document.querySelector("button");
    if (send instanceof dom.window.HTMLButtonElement) {
      send.disabled = false;
      send.classList.remove("ds-button--disabled");
    }
  });
  let phase: "idle" | "generating" | "finished" = "idle";
  let pendingRequest: string | null = null;
  let echoReads = options.echoDelayReads ?? 0;
  const appendRequest = (value: string) => {
    const request = document.createElement("div");
    request.setAttribute("data-virtual-list-item-key", "submitted-request");
    request.textContent = value;
    document.body.append(request);
  };
  document.addEventListener("click", (event) => {
    if (
      !(event.target instanceof dom.window.HTMLElement) ||
      !event.target.closest(
        'button[aria-label="Send"], button.ds-button--primary',
      )
    )
      return;
    const input = document.querySelector("textarea");
    if (!(input instanceof dom.window.HTMLTextAreaElement))
      throw new Error("Missing textarea");
    submissions.push(input.value);
    if (options.afterSendBody) {
      document.body.replaceChildren(
        document.importNode(JSDOM.fragment(options.afterSendBody), true),
      );
      return;
    }
    if (options.echoRequest) {
      if (echoReads > 0) pendingRequest = input.value;
      else appendRequest(input.value);
    }
    input.value = "";
    const send = document.querySelector("button");
    if (send instanceof dom.window.HTMLButtonElement) send.disabled = true;
    if (options.showGeneration !== false || options.instantReply) {
      const stop = document.createElement("button");
      stop.setAttribute("data-fixture-stop", "");
      if (options.iconControls) {
        stop.setAttribute("role", "button");
        stop.className = "ds-button--primary ds-button--circle";
        stop.innerHTML = '<svg><path d="M2 4.88C2 3.68009"></path></svg>';
      } else stop.setAttribute("aria-label", "Stop generating");
      if (!options.instantReply) document.body.append(stop);
      if (options.chatUrlAtGenerationStart)
        dom.reconfigure({ url: options.chatUrlAtGenerationStart });
      phase = "generating";
    }
  });
  const page = {
    async evaluate(
      operation: (...args: never[]) => unknown,
      ...args: unknown[]
    ) {
      if (navigationFailures-- > 0)
        throw new Error(
          "Execution context was destroyed, most likely because of a navigation.",
        );
      const previousSubmissions = submissions.length;
      const previousPhase = phase;
      const result = runInContext(
        `(${operation.toString()})(...${JSON.stringify(args)})`,
        context,
      );
      if (options.clickResultLost && submissions.length > previousSubmissions)
        throw new Error("Browser connection lost after the click");
      if (hydrationReads > 0 && --hydrationReads === 0) {
        document.body.innerHTML = body;
        dom.reconfigure({ url: targetUrl });
      }
      if (
        pendingRequest !== null &&
        submissions.length === previousSubmissions &&
        --echoReads === 0
      ) {
        appendRequest(pendingRequest);
        pendingRequest = null;
      }
      if (previousPhase === "generating") {
        document.querySelector("[data-fixture-stop]")?.remove();
        const reply = document.createElement("div");
        reply.className = "ds-message";
        if (options.virtualize) {
          document.querySelector("[data-virtual-list-item-key]")?.remove();
          reply.setAttribute("data-virtual-list-item-key", "4");
        }
        const thinking = document.createElement("div");
        thinking.className = "ds-think-content";
        thinking.textContent = "This must never be parsed as the answer.";
        const final = document.createElement("div");
        final.className = "ds-assistant-message-main-content";
        if (options.answerHtml === undefined)
          final.textContent =
            options.answer ?? '{"kind":"final","text":"ready"}';
        else final.append(JSDOM.fragment(options.answerHtml));
        reply.append(thinking, final);
        document.body.append(reply);
        if (options.chatUrlAfterGeneration)
          dom.reconfigure({ url: options.chatUrlAfterGeneration });
        phase = "finished";
      }
      return result;
    },
    async fill(selector: string, value: string) {
      if (value.includes("\n"))
        throw new Error("Typing a newline submits this website's composer");
      const input = document.querySelector(selector);
      if (!(input instanceof dom.window.HTMLTextAreaElement))
        throw new Error("Missing textarea");
      input.value = value;
      const send = document.querySelector("button");
      if (send instanceof dom.window.HTMLButtonElement) {
        send.disabled = false;
        send.classList.remove("ds-button--disabled");
      }
    },
    async click(selector: string) {
      pointerClicks++;
      if (options.pointerUnavailable)
        throw new Error("Send control is outside the native viewport");
      const control = document.querySelector(selector);
      if (!(control instanceof dom.window.HTMLElement))
        throw new Error("Missing control");
      control.click();
      if (options.clickResultLost)
        throw new Error("Browser connection lost after the click");
    },
  };
  let tick = 0;
  let remainingDraft: string | null = null;
  context.browser = {
    async listPages() {
      return [{ id: "dedicated" }];
    },
    async getPage() {
      if (getPageFailures-- > 0)
        throw new Error(
          "No page with target id stale-target. Use browser.listPages() to see open pages.",
        );
      return page;
    },
  };
  context.setTimeout = (callback: () => void) => {
    callback();
  };
  context.Date = class extends Date {
    static override now() {
      tick += 1_000;
      return tick;
    }
  };
  return {
    get draft() {
      return remainingDraft;
    },
    get replyMarkup() {
      return replyMarkup;
    },
    submissions,
    drafts,
    writesBeforeReady,
    pointerClicks: () => pointerClicks,
    async run(script: string): Promise<unknown> {
      try {
        return JSON.parse(await runInContext(script, context));
      } finally {
        remainingDraft = document.querySelector("textarea")?.value ?? null;
        replyMarkup =
          document.querySelector(".ds-assistant-message-main-content")
            ?.innerHTML ?? null;
        dom.window.close();
      }
    },
  };
}

describe("DeepSeek browser UI exchange", () => {
  it.each([
    { body: '<input type="password">', code: "login_required" },
    { body: "<h1>Security verification</h1>", code: "verification_required" },
    {
      body: '<div role="alert">server busy SECRET_COOKIE</div>',
      code: "service_unavailable",
    },
    {
      body: '<div role="alert">model unavailable SECRET_COOKIE</div>',
      code: "model_unavailable",
    },
    { body: "<main>Unknown page SECRET_COOKIE</main>", code: "layout_changed" },
  ])("returns a safe $code before sending", async ({ body, code }) => {
    const browser = fixture({ body });
    const result = await browser.run(buildExchangeScript("must not send"));
    expect(result).toMatchObject({
      status: "blocked",
      diagnostic: { code, sendOutcome: "not_sent", automaticRetry: false },
    });
    expect(JSON.stringify(result)).not.toContain("SECRET_COOKIE");
    expect(browser.submissions).toEqual([]);
  });
  it.each([
    { body: '<input type="password">', code: "login_required" },
    { body: "<h1>Security verification</h1>", code: "verification_required" },
    {
      body: '<div role="alert">server busy SECRET_COOKIE</div>',
      code: "service_unavailable",
    },
    {
      body: '<div role="alert">model unavailable SECRET_COOKIE</div>',
      code: "model_unavailable",
    },
    { body: "<main>Unknown page SECRET_COOKIE</main>", code: "layout_changed" },
  ])(
    "keeps an unknown send outcome after $code instead of submitting again",
    async ({ body, code }) => {
      const browser = fixture({ afterSendBody: body });
      const result = await browser.run(buildExchangeScript("one send"));
      expect(result).toMatchObject({
        status: "blocked",
        diagnostic: { code, sendOutcome: "unknown", automaticRetry: false },
      });
      expect(JSON.stringify(result)).not.toContain("SECRET_COOKIE");
      expect(browser.submissions).toEqual(["one send"]);
    },
  );
  it("reports a lost click response as unknown without echoing browser errors", async () => {
    const browser = fixture({ clickResultLost: true });
    expect(
      await browser.run(buildExchangeScript("one uncertain send")),
    ).toMatchObject({
      status: "blocked",
      diagnostic: {
        code: "browser_unavailable",
        sendOutcome: "unknown",
        automaticRetry: false,
      },
    });
    expect(browser.submissions).toEqual(["one uncertain send"]);
  });
  it("submits once through the page button when native pointer input cannot reach Send", async () => {
    const browser = fixture({ pointerUnavailable: true });
    expect(await browser.run(buildExchangeScript("offscreen Send"))).toEqual({
      status: "reply",
      reply: { kind: "final", text: "ready" },
      conversationUrl: "https://chat.deepseek.com/a/chat/s/test",
    });
    expect(browser.submissions).toEqual(["offscreen Send"]);
    expect(browser.drafts).toEqual(["offscreen Send"]);
    expect(browser.pointerClicks()).toBe(0);
  });

  it.each([
    { name: "an initial placeholder", options: { hydrationReads: 2 } },
    {
      name: "a destroyed navigation context",
      options: { navigationFailures: 1 },
    },
    { name: "a stale page target", options: { getPageFailures: 1 } },
  ])("waits for $name before writing the first draft", async ({ options }) => {
    const browser = fixture(options);
    expect(
      await browser.run(buildExchangeScript("wait for the page")),
    ).toMatchObject({
      status: "reply",
      reply: { kind: "final", text: "ready" },
    });
    expect(browser.submissions).toEqual(["wait for the page"]);
    expect(browser.drafts).toEqual(["wait for the page"]);
    expect(browser.writesBeforeReady).toEqual([]);
  });

  it("leaves an unready page untouched when the readiness wait expires", async () => {
    const browser = fixture({ hydrationReads: 100 });
    expect(
      await browser.run(buildExchangeScript("do not write yet")),
    ).toMatchObject({
      status: "blocked",
    });
    expect(browser.submissions).toEqual([]);
    expect(browser.drafts).toEqual([]);
  });

  it("never retries a click whose result was lost after the website received it", async () => {
    const browser = fixture({ clickResultLost: true });
    expect(
      await browser.run(buildExchangeScript("send only once")),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("do not resend automatically"),
    });
    expect(browser.submissions).toEqual(["send only once"]);
    expect(browser.drafts).toEqual(["send only once"]);
  });

  it("recognizes the observed unlabelled website send and stop icons with disabled state", async () => {
    const page = fixture({
      url: "https://chat.deepseek.com/",
      body: '<textarea placeholder="Сообщение для DeepSeek"></textarea><button role="button" class="ds-button--primary ds-button--circle ds-button--disabled"><svg><path d="M8.3125 0.980206"></path></svg></button>',
      iconControls: true,
      chatUrlAtGenerationStart: "https://chat.deepseek.com/a/chat/s/created",
    });
    expect(await page.run(buildExchangeScript("test icon controls"))).toEqual({
      status: "reply",
      reply: { kind: "final", text: "ready" },
      conversationUrl: "https://chat.deepseek.com/a/chat/s/created",
    });
    expect(page.submissions).toEqual(["test icon controls"]);
  });
  it("submits literal text once and parses only the final assistant after generation stops", async () => {
    const browser = fixture();
    const text = 'literal ` ${globalThis.injected=true} "\n</script>';
    expect(await browser.run(buildExchangeScript(text))).toEqual({
      status: "reply",
      reply: { kind: "final", text: "ready" },
      conversationUrl: "https://chat.deepseek.com/a/chat/s/test",
    });
    expect(browser.submissions).toEqual([text]);
  });

  it("matches virtualized replies by observed message keys even when the visible count stays constant", async () => {
    const browser = fixture({
      virtualize: true,
      body: '<div data-virtual-list-item-key="1"><div class="ds-assistant-message-main-content">old one</div></div><div data-virtual-list-item-key="2"><div class="ds-assistant-message-main-content">old two</div></div><div data-virtual-list-item-key="3"><div class="ds-assistant-message-main-content">{&quot;kind&quot;:&quot;final&quot;,&quot;text&quot;:&quot;ready&quot;}</div></div><textarea id="chat-input"></textarea><button aria-label="Send" disabled>Send</button>',
    });
    expect(
      await browser.run(buildExchangeScript("same final text")),
    ).toMatchObject({
      status: "reply",
      reply: { kind: "final", text: "ready" },
    });
    expect(browser.submissions).toEqual(["same final text"]);
  });

  it("accepts a new completed reply when generation finishes between polls and the Send control returns", async () => {
    const browser = fixture({ instantReply: true });
    expect(await browser.run(buildExchangeScript("fast answer"))).toMatchObject(
      { status: "reply", reply: { kind: "final", text: "ready" } },
    );
    expect(browser.submissions).toEqual(["fast answer"]);
  });

  it("tracks a fresh conversation when its URL changes before generation is observed", async () => {
    const browser = fixture({
      url: "https://chat.deepseek.com/",
      instantReply: true,
      echoRequest: true,
      chatUrlAtGenerationStart: "https://chat.deepseek.com/a/chat/s/created",
    });
    expect(
      await browser.run(buildExchangeScript("first request\nnext line")),
    ).toEqual({
      status: "reply",
      reply: { kind: "final", text: "ready" },
      conversationUrl: "https://chat.deepseek.com/a/chat/s/created",
    });
    expect(browser.submissions).toEqual(["first request\nnext line"]);
  });

  it("refuses an unobserved fresh-chat transition without the submitted request", async () => {
    const browser = fixture({
      url: "https://chat.deepseek.com/",
      instantReply: true,
      chatUrlAtGenerationStart: "https://chat.deepseek.com/a/chat/s/unrelated",
    });
    expect(
      await browser.run(buildExchangeScript("first request")),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("changed conversations"),
    });
    expect(browser.submissions).toEqual(["first request"]);
  });

  it.each([1, 2])(
    "waits read-only when a new conversation URL precedes the submitted request by %s reads",
    async (echoDelayReads) => {
      const browser = fixture({
        url: "https://chat.deepseek.com/",
        instantReply: true,
        echoRequest: true,
        echoDelayReads,
        chatUrlAtGenerationStart: "https://chat.deepseek.com/a/chat/s/created",
      });
      expect(
        await browser.run(
          buildExchangeScript("first request with delayed echo"),
        ),
      ).toEqual({
        status: "reply",
        reply: { kind: "final", text: "ready" },
        conversationUrl: "https://chat.deepseek.com/a/chat/s/created",
      });
      expect(browser.submissions).toEqual(["first request with delayed echo"]);
      expect(browser.drafts).toEqual(["first request with delayed echo"]);
    },
  );

  it.each([
    "https://chat.deepseek.com/a/chat/s/other-chat",
    "https://chat.deepseek.com/",
  ])(
    "blocks a second transition to %s while waiting for the first chat's request echo",
    async (chatUrlAfterGeneration) => {
      const browser = fixture({
        url: "https://chat.deepseek.com/",
        instantReply: true,
        echoRequest: true,
        echoDelayReads: 2,
        chatUrlAtGenerationStart: "https://chat.deepseek.com/a/chat/s/created",
        chatUrlAfterGeneration,
      });
      expect(
        await browser.run(buildExchangeScript("do not accept another chat")),
      ).toMatchObject({
        status: "blocked",
        reason: expect.stringContaining("changed conversations"),
      });
      expect(browser.submissions).toEqual(["do not accept another chat"]);
      expect(browser.drafts).toEqual(["do not accept another chat"]);
    },
  );

  it("inserts a multiline protocol draft atomically without typing submission keys", async () => {
    const browser = fixture();
    const text =
      'Protocol first paragraph\n\nInstructions and \"quoted\" text\nUser request';
    expect(await browser.run(buildExchangeScript(text))).toMatchObject({
      status: "reply",
    });
    expect(browser.submissions).toEqual([text]);
  });

  it("refuses another conversation before filling even when the page is otherwise ready", async () => {
    const browser = fixture();
    expect(
      await browser.run(
        buildExchangeScript(
          "must not send",
          "https://chat.deepseek.com/a/chat/s/original",
        ),
      ),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("bound to this BB thread"),
    });
    expect(browser.submissions).toEqual([]);
    expect(browser.draft).toBe("");
  });

  it.each([
    {
      name: "sign-in",
      options: { url: "https://chat.deepseek.com/sign_in" },
      reason: /sign in manually/i,
    },
    {
      name: "verification",
      options: {
        url: "https://chat.deepseek.com/verify",
        body: "<h1>Security verification</h1>",
      },
      reason: /complete the verification manually/i,
    },
  ])(
    "shows $name guidance before a pinned conversation mismatch without sending",
    async ({ options, reason }) => {
      const browser = fixture(options);
      expect(
        await browser.run(
          buildExchangeScript(
            "Do not send while authentication is required",
            "https://chat.deepseek.com/a/chat/s/original",
          ),
        ),
      ).toMatchObject({
        status: "blocked",
        reason: expect.stringMatching(reason),
      });
      expect(browser.submissions).toEqual([]);
      expect(browser.drafts).toEqual([]);
    },
  );

  it("rejects valid action JSON from a different same-origin conversation after generation", async () => {
    const browser = fixture({
      chatUrlAfterGeneration: "https://chat.deepseek.com/a/chat/s/other-chat",
      answer:
        '{"kind":"actions","text":"Wrong conversation","actions":[{"id":"wrong","kind":"command","command":"echo wrong"}]}',
    });
    expect(
      await browser.run(buildExchangeScript("original request")),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("changed conversations"),
    });
    expect(browser.submissions).toEqual(["original request"]);
  });

  it.each(["https://chat.deepseek.com/", "https://chat.deepseek.com/a/chat"])(
    "allows one new conversation transition from %s while its generation is observed",
    async (url) => {
      const browser = fixture({
        url,
        chatUrlAtGenerationStart: "https://chat.deepseek.com/a/chat/s/new-chat",
      });
      expect(
        await browser.run(buildExchangeScript("create conversation")),
      ).toEqual({
        status: "reply",
        reply: { kind: "final", text: "ready" },
        conversationUrl: "https://chat.deepseek.com/a/chat/s/new-chat",
      });
      expect(browser.submissions).toEqual(["create conversation"]);
    },
  );

  it("does not allow a second conversation transition after creating a chat", async () => {
    const browser = fixture({
      url: "https://chat.deepseek.com/",
      chatUrlAtGenerationStart:
        "https://chat.deepseek.com/a/chat/s/created-chat",
      chatUrlAfterGeneration: "https://chat.deepseek.com/a/chat/s/other-chat",
    });
    expect(
      await browser.run(buildExchangeScript("create conversation")),
    ).toMatchObject({
      status: "blocked",
      reason: expect.stringContaining("changed conversations"),
    });
    expect(browser.submissions).toEqual(["create conversation"]);
  });

  it.each([
    { url: "https://example.com/", status: "layout_changed" },
    { url: "https://chat.deepseek.com/sign_in", status: "login_required" },
    { body: "<h1>Security verification</h1>", status: "verification_required" },
    {
      body: '<textarea id="chat-input"></textarea><button aria-label="Stop generating">Stop</button>',
      status: "generating",
    },
  ])(
    "reports $status without submitting or navigating",
    async ({ status, ...options }) => {
      const browser = fixture(options);
      expect(await browser.run(buildInspectScript())).toMatchObject({ status });
      expect(browser.submissions).toEqual([]);
    },
  );

  it("preserves an existing unsent draft", async () => {
    const browser = fixture({
      body: '<textarea id="chat-input">my draft</textarea><button aria-label="Send">Send</button>',
    });
    expect(await browser.run(buildExchangeScript("next"))).toMatchObject({
      status: "blocked",
    });
    expect(browser.submissions).toEqual([]);
    expect(browser.draft).toBe("my draft");
  });

  it("does not resubmit after an unobserved generation start", async () => {
    const browser = fixture({ showGeneration: false });
    expect(await browser.run(buildExchangeScript("next"))).toMatchObject({
      status: "blocked",
    });
    expect(browser.submissions).toEqual(["next"]);
  });

  it("blocks a completed malformed answer without another message", async () => {
    const browser = fixture({ answer: '{"kind":"final","text":' });
    expect(await browser.run(buildExchangeScript("next"))).toMatchObject({
      status: "blocked",
    });
    expect(browser.submissions).toEqual(["next"]);
  });
});

describe("DeepSeek text-only browser replies", () => {
  it.each([
    "Ordinary reply with no JSON envelope.",
    '{"check":"nested JSON","value":"quoted"}',
    '{"kind":"final","text":"{"nested":"unescaped"}"}',
    '{"kind":"actions","text":"untrusted","actions":[{"id":"x","kind":"command","command":"do-not-run"}]}',
  ])(
    "returns completed text unchanged without treating its content as actions: %s",
    async (answer) => {
      const browser = fixture({ answer });
      expect(
        await browser.run(
          buildExchangeScript("text-only request", null, "text"),
        ),
      ).toMatchObject({
        status: "reply",
        reply: { kind: "final", text: answer },
      });
      expect(browser.submissions).toEqual(["text-only request"]);
    },
  );
});

it("bounds text-only answers without submitting another request", async () => {
  const browser = fixture({ answer: "x".repeat(200001) });
  expect(
    await browser.run(buildExchangeScript("bounded text", null, "text")),
  ).toMatchObject({
    status: "blocked",
    reason: expect.stringContaining("bounded reply limit"),
  });
  expect(browser.submissions).toEqual(["bounded text"]);
});

describe("DeepSeek reply text boundaries", () => {
  it.each([
    {
      name: "paragraph and inline spacing",
      html: "<p>One <strong>bold</strong> word.</p><p>Two</p>",
      expected: "One bold word.\n\nTwo",
    },
    {
      name: "preformatted indentation between paragraphs",
      html: "<p>Code:</p><pre><code>  first\n    second\n</code></pre><p>After</p>",
      expected: "Code:\n\n  first\n    second\n\nAfter",
    },
    {
      name: "nested block and explicit line breaks with excluded controls",
      html: '<div>First<span> inline</span><br>line</div><div class="ds-think-content">private reasoning</div><button>Copy</button><div>Last <span>word</span></div>',
      expected: "First inline\nline\nLast word",
    },
    {
      name: "leading indentation and final newline of a preformatted-only answer",
      html: "<pre><code>  first\n    second\n</code></pre>",
      expected: "  first\n    second\n",
    },
  ])(
    "preserves $name without editing the live reply",
    async ({ html, expected }) => {
      const browser = fixture({ answerHtml: html });
      expect(
        await browser.run(buildExchangeScript("One new request", null, "text")),
      ).toEqual({
        status: "reply",
        reply: { kind: "final", text: expected },
        conversationUrl: "https://chat.deepseek.com/a/chat/s/test",
      });
      expect(browser.replyMarkup).toBe(html);
      expect(browser.submissions).toEqual(["One new request"]);
    },
  );
});

describe("shared WEB chat driver", () => {
  const cases = [
    [
      "deepseek-web",
      "https://chat.deepseek.com/",
      "/a/chat/s/test",
      "<textarea id='chat-input'></textarea>",
      "<button aria-label='Send'></button>",
      ".ds-assistant-message-main-content",
    ],
    [
      "claude-web",
      "https://claude.ai/new",
      "/chat/test",
      "<div class='ProseMirror' contenteditable='true'></div>",
      "<button data-testid='send-button'></button>",
      ".font-claude-response",
    ],
    [
      "kimi-web",
      "https://www.kimi.com/",
      "/chat/test",
      "<div class='chat-input-editor' contenteditable='true'></div>",
      "<div class='send-button-container'><i class='send-icon'></i></div>",
      ".segment-assistant .markdown",
    ],
    [
      "qwen-web",
      "https://chat.qwen.ai/",
      "/c/test",
      "<textarea class='message-input-textarea'></textarea>",
      "<div class='message-input-right-button-send'></div>",
      ".chat-message-assistant .markdown-body",
    ],
  ] as const;
  it.each(cases)(
    "blocks guest mode and foreign tabs for %s",
    async (id, url, _path, editor, send) => {
      const guest = fixture({
        url,
        body: editor + send + "<button>登录</button>",
      });
      expect(
        await guest.run(buildExchangeScript("x", null, "text", id)),
      ).toMatchObject({
        status: "blocked",
        diagnostic: { code: "login_required", sendOutcome: "not_sent" },
      });
      expect(guest.drafts).toEqual([]);
      const other = fixture({
        url: "https://example.org/",
        body: editor + send,
      });
      expect(await other.run(buildInspectScript(id))).toMatchObject({
        status: "layout_changed",
      });
    },
  );
  const scenarios = [
    ...cases.map((row) => [...row, "standard"] as const),
    [...cases[1], "paragraphs"],
    [...cases[1], "deferred"],
    [...cases[1], "paste-attachment"],
    [...cases[3], "ignored-click"],
    [...cases[3], "delayed-send"],
    [...cases[3], "copy-marker"],
    [...cases[1], "truncated"],
    [...cases[3], "hidden-send"],
    [...cases[3], "stop-transition"],
    [...cases[3], "unfinished"],
  ] as const;
  it.each(scenarios)(
    "checks submission and completion for %s case %#",
    async (id, url, path, editor, send, originalAnswer, scenario) => {
      const rich = scenario === "paragraphs" || scenario === "truncated" || scenario === "deferred";
      const message = rich ? "First line\n\nТретья строка" : "hello";
      const hidden =
        scenario === "copy-marker" ||
        scenario === "hidden-send" ||
        scenario === "unfinished" ||
        scenario === "stop-transition";
      const answer = scenario === "copy-marker"
        ? ".qwen-chat-message-assistant .markdown"
        : hidden
        ? ".qwen-chat-message-assistant .qwen-markdown"
        : originalAnswer;
      const dom = new JSDOM(editor + send, { url, runScripts: "outside-only" });
      try {
        const context = dom.getInternalVMContext();
        runInContext(
          `
 HTMLElement.prototype.getBoundingClientRect=()=>({width:200,height:45});
 Object.defineProperty(HTMLElement.prototype,"isContentEditable",{get(){return this.hasAttribute("contenteditable")}});
 document.execCommand=(command,_,text)=>{if(command!=="insertText")throw Error("unexpected command");document.activeElement.textContent=text;};
 `,
          context,
        );
        const doc = dom.window.document;
        const input = doc.body.firstElementChild!;
        if (scenario === "paste-attachment") {
          runInContext(`
            class DataTransfer { setData() {} }
            class ClipboardEvent extends Event {}
          `, context);
          input.addEventListener("paste", (event) => {
            event.preventDefault();
            input.textContent = "\uFFFC";
          });
        }
        const deferred: Element[] = [];
        if (rich) {
          runInContext(
            `
            class DataTransfer {
              setData(type, text) { this.text = text; }
              getData() { return this.text; }
            }
            class ClipboardEvent extends Event {
              constructor(type, options) { super(type, options); this.clipboardData = options.clipboardData; }
            }
            document.execCommand = () => { throw Error("must not insert twice"); };
          `,
            context,
          );
          input.addEventListener("paste", (event) => {
            event.preventDefault();
            const text = (event as ClipboardEvent).clipboardData!.getData(
              "text/plain",
            );
            for (const line of (scenario === "truncated"
              ? text.slice(0, -1)
              : text
            ).split("\n")) {
              const p = doc.createElement("p");
              if (line) p.textContent = line;
              else {
                const br = doc.createElement("br");
                br.className = "ProseMirror-trailingBreak";
                p.append(br);
              }
              if (scenario === "deferred") deferred.push(p);
              else input.append(p);
            }
          });
        }
        const sent: string[] = [];
        let tick = 0;
        const submit = doc.body.lastElementChild!;
        if (scenario === "delayed-send") submit.setAttribute("aria-disabled", "true");
        submit.addEventListener("click", () => {
          if (hidden) submit.remove();
          if (scenario === "stop-transition") {
            const stop = doc.createElement("button");
            stop.className = "message-input-right-button-stop";
            doc.body.append(stop);
          }
          sent.push(
            rich
              ? Array.from(input.children, (el) => el.textContent).join("\n")
              : "value" in input
                ? String(input.value)
                : (input.textContent ?? ""),
          );
          if (scenario === "ignored-click") return;
          if ("value" in input) input.value = "";
          else input.textContent = "";
          dom.reconfigure({ url: new URL(path, url).href });
          const user = doc.createElement("div");
          user.setAttribute("data-role", "user");
          user.textContent = message;
          doc.body.append(user);
          let parent = doc.body;
          for (const part of answer.split(" ")) {
            const el = doc.createElement("div");
            el.className = part.slice(1);
            parent.append(el);
            parent = el;
          }
          parent.textContent = "part";
        });
        context.Date = class extends Date {
          static override now() {
            return tick;
          }
        };
        context.setTimeout = (cb: () => void) => {
          if (deferred.length) input.append(...deferred.splice(0));
          if (scenario === "delayed-send") submit.removeAttribute("aria-disabled");
          tick += 250;
          const reply = doc.querySelector(answer);
          if (reply && tick >= (hidden ? 1750 : 500)) {
            doc.querySelector(".message-input-right-button-stop")?.remove();
            reply.textContent = "complete";
            if (scenario === "copy-marker" && !doc.querySelector("[data-testid=copy-message]")) {
              const copy = doc.createElement("button");
              copy.setAttribute("data-testid", "copy-message");
              reply.parentElement!.append(copy);
            }
            if (scenario === "hidden-send")
              reply.parentElement!.setAttribute("data-status", "finished");
          }
          cb();
        };
        context.browser = {
          listPages: async () => [{ id: "only" }],
          getPage: async () => ({
            evaluate: async (op: () => unknown, ...args: unknown[]) =>
              runInContext(
                `(${op.toString()})(...${JSON.stringify(args)})`,
                context,
              ),
          }),
        };
        const result = JSON.parse(
          await runInContext(
            buildExchangeScript(message, null, "text", id),
            context,
          ),
        );
        expect(sent).toEqual(scenario === "truncated" ? [] : [message]);
        if (scenario === "ignored-click") {
          expect(result).toMatchObject({
            status: "blocked",
            diagnostic: { sendOutcome: "unknown", automaticRetry: false },
          });
          expect(result.reason).toMatch(/submission unconfirmed/);
          expect(result.reason).not.toContain(message);
          expect(tick).toBeLessThan(10000);
          return;
        }
        if (scenario === "truncated" || scenario === "unfinished") {
          expect(result.status).toBe("blocked");
          expect(result.diagnostic.sendOutcome).toBe(scenario === "truncated" ? "not_sent" : "unknown");
          expect(result.reason).not.toContain(message);
          expect(result.reason).toMatch(
            scenario === "truncated" ? /complete draft/ : /Timed out/,
          );
          return;
        }
        expect(result).toMatchObject({
          status: "reply",
          reply: { kind: "final", text: "complete" },
          conversationUrl: new URL(path, url).href,
        });
      } finally {
        dom.window.close();
      }
    },
  );
});
