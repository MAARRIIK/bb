import { z } from "zod";

export const siteId = z.enum([
  "deepseek-web",
  "claude-web",
  "kimi-web",
  "qwen-web",
]);
export type SiteId = z.infer<typeof siteId>;

export const sites = {
  "deepseek-web": {
    name: "DeepSeek",
    origin: "https://chat.deepseek.com",
    home: "/",
    roots: ["/", "/a/chat", "/a/chat/"],
    chat: "^/a/chat/s/[^/]+/?$",
    editors: [
      "textarea#chat-input",
      'textarea[placeholder*="DeepSeek"]',
      '[contenteditable="true"][role="textbox"]',
    ],
    send: '[role="button"].ds-button--primary.ds-button--circle:has(svg path[d^="M8.3125 0.980206"])',
    stop: '[role="button"].ds-button--primary.ds-button--circle:has(svg path[d^="M2 4.88C2 3.68009"])',
    answers: ".ds-assistant-message-main-content",
    requests: "[data-virtual-list-item-key]",
  },
  "claude-web": {
    name: "Claude",
    origin: "https://claude.ai",
    home: "/new",
    roots: ["/", "/new", "/new/"],
    chat: "^/chat/[a-zA-Z0-9_-]+/?$",
    editors: [
      'div.ProseMirror[contenteditable="true"]',
      '[data-testid="chat-input"][contenteditable="true"]',
    ],
    send: 'button[data-testid="send-button"]',
    stop: 'button[data-testid="stop-button"]',
    answers: '.font-claude-response,[data-testid="assistant-message"]',
    requests: '[data-testid="user-message"]',
  },
  "kimi-web": {
    name: "Kimi",
    origin: "https://www.kimi.com",
    home: "/",
    roots: ["/"],
    chat: "^/chat/[a-zA-Z0-9_-]+/?$",
    editors: ['.chat-input-editor[contenteditable="true"]'],
    send: ".send-button-container:has(.send-icon)",
    stop: ".send-button-container:has(.stop-icon)",
    answers:
      ".segment-assistant .markdown,.chat-content-item-assistant .markdown",
    requests: ".segment-user,.chat-content-item-user",
  },
  "qwen-web": {
    name: "Qwen",
    origin: "https://chat.qwen.ai",
    home: "/",
    roots: ["/"],
    chat: "^/c/[a-zA-Z0-9_-]+/?$",
    editors: ["textarea.message-input-textarea", "textarea#chat-input"],
    send: ".message-input-right-button-send",
    stop: ".message-input-right-button-stop",
    answers:
      ":is(.chat-message-assistant,.qwen-chat-message-assistant) :is(.markdown-body,.qwen-markdown,.markdown)",
    requests: ".chat-message-user,.qwen-chat-message-user",
  },
} as const;

export function isSiteUrl(id: SiteId, value: string) {
  const url = new URL(value);
  const site = sites[id];
  return (
    url.origin === site.origin &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (site.roots.some((path) => path === url.pathname) ||
      new RegExp(site.chat).test(url.pathname))
  );
}
