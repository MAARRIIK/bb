const sections = new Set([
  "components",
  "themes",
  "templates",
  "apps",
  "icons",
  "video",
]);
const forbidden = new Set([
  "api",
  "r",
  "auth",
  "admin",
  "preview",
  "sign-in",
  "bookmarks",
]);

function decode(value) {
  return value.replace(
    /<!\[CDATA\[([\s\S]*?)\]\]>|&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi,
    (match, cdata, entity) => {
      if (cdata !== undefined) return cdata;
      const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
      if (entity[0] !== "#") return named[entity.toLowerCase()] ?? match;
      const n =
        entity[1].toLowerCase() === "x"
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
        ? String.fromCodePoint(n)
        : match;
    },
  );
}

export function normalizeCatalogUrl(value, base = "https://21st.dev") {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value, base);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "21st.dev" ||
      url.port ||
      url.username ||
      url.password
    )
      return null;
    const segments = decodeURIComponent(url.pathname)
      .toLowerCase()
      .split("/")
      .filter(Boolean);
    if (
      forbidden.has(segments[0]) ||
      (segments[0] === "community" && segments[1] === "bookmarks")
    )
      return null;
    for (const [key, candidate] of url.searchParams) {
      if (key.toLowerCase() !== "preview") continue;
      const nested = new URL(candidate, url.origin);
      if (
        nested.origin === url.origin &&
        /^\/@[^/]+\/(components|themes|templates)\/[^/]+\/?$/.test(
          nested.pathname,
        )
      )
        return normalizeCatalogUrl(nested.href);
    }
    url.search = "";
    url.hash = "";
    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    return url.href.replace(/\/$/, "");
  } catch {
    return null;
  }
}

export function classifyCatalogUrl(value) {
  const normalized = normalizeCatalogUrl(value);
  if (!normalized) return null;
  const parts = new URL(normalized).pathname.split("/").filter(Boolean);
  if (
    parts.length === 3 &&
    parts[0].startsWith("@") &&
    parts[0].length > 1 &&
    ["components", "themes", "templates"].includes(parts[1])
  ) {
    return {
      kind: "item",
      sections: [parts[1]],
      author: parts[0].slice(1),
      slug: parts[2],
    };
  }
  if (parts[0] !== "community" || !sections.has(parts[1])) return null;
  if (
    parts[1] === "themes" &&
    parts.length === 3 &&
    !["popular", "newest", "week", "featured"].includes(parts[2])
  )
    return { kind: "item", sections: ["themes"], slug: parts[2] };
  if (
    parts[1] === "apps" &&
    parts.length === 3 &&
    !["popular", "newest", "week", "featured"].includes(parts[2])
  )
    return { kind: "item", sections: ["apps"], slug: parts[2] };
  return { kind: "collection", sections: [parts[1]] };
}

function field(xml, name) {
  const match = xml.match(
    new RegExp(
      `<(?:(?:[\\w.-]+):)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[\\w.-]+):)?${name}\\s*>`,
      "i",
    ),
  );
  return match ? decode(match[1].trim()).trim() : undefined;
}

function safeMedia(value, base) {
  if (!value) return undefined;
  try {
    const url = new URL(value, base);
    if (url.protocol !== "https:" || url.username || url.password)
      return undefined;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

export function parseSitemap(xml) {
  const sitemaps = [];
  const entries = [];
  const index = /<(?:[\w.-]+:)?sitemapindex\b/i.test(xml);
  const element = index ? "sitemap" : "url";
  const blocks = new RegExp(
    `<(?:(?:[\\w.-]+):)?${element}\\b[^>]*>([\\s\\S]*?)<\\/(?:(?:[\\w.-]+):)?${element}\\s*>`,
    "gi",
  );
  for (const match of xml.matchAll(blocks)) {
    const body = match[1];
    const videoBlock = body.match(
      /<(?:[\w.-]+:)?video\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?video\s*>/i,
    )?.[1];
    const main = videoBlock
      ? body.replace(
          /<(?:[\w.-]+:)?video\b[^>]*>[\s\S]*?<\/(?:[\w.-]+:)?video\s*>/i,
          "",
        )
      : body;
    const url = normalizeCatalogUrl(field(main, "loc"));
    if (!url) continue;
    if (index) {
      if (!sitemaps.includes(url)) sitemaps.push(url);
      continue;
    }
    const entry = { url };
    const lastModified = field(main, "lastmod");
    if (lastModified) entry.lastModified = lastModified;
    if (videoBlock) {
      const video = {};
      for (const [source, target] of [
        ["title", "title"],
        ["description", "description"],
        ["publication_date", "publishedAt"],
      ]) {
        const value = field(videoBlock, source);
        if (value) video[target] = value;
      }
      for (const [source, target] of [
        ["thumbnail_loc", "thumbnailUrl"],
        ["content_loc", "contentUrl"],
      ]) {
        const value = safeMedia(field(videoBlock, source), url);
        if (value) video[target] = value;
      }
      const duration = field(videoBlock, "duration");
      if (
        duration &&
        /^\d+$/.test(duration) &&
        Number.isSafeInteger(Number(duration))
      )
        video.durationSeconds = Number(duration);
      entry.video = video;
    }
    entries.push(entry);
  }
  return { sitemaps, entries };
}

function attributes(tag) {
  const result = {};
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  pattern.lastIndex = tag.indexOf(" ") + 1;
  for (const match of tag.matchAll(pattern))
    result[match[1].toLowerCase()] = decode(
      match[2] ?? match[3] ?? match[4] ?? "",
    );
  return result;
}

export function extractPageLinks(html, base) {
  const links = new Set();
  for (const match of html.matchAll(/<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const href = attributes(match[0]).href;
    if (!href) continue;
    const url = normalizeCatalogUrl(href, base);
    if (url && classifyCatalogUrl(url)) links.add(url);
  }
  return [...links];
}

export function extractPageMetadata(html, base) {
  const result = {};
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i);
  if (title) result.title = decode(title[1].trim());
  for (const match of html.matchAll(/<meta\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
    const attrs = attributes(match[0]);
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if (key === "description" && attrs.content && !result.description)
      result.description = attrs.content;
    if (key === "og:image" && attrs.content && !result.imageUrl) {
      const image = safeMedia(attrs.content, base);
      if (image) result.imageUrl = image;
    }
  }
  for (const match of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
  )) {
    if (
      (attributes("<script " + match[1] + ">").type ?? "").toLowerCase() !==
      "application/ld+json"
    )
      continue;
    let data;
    try {
      data = JSON.parse(match[2]);
    } catch {
      continue;
    }
    const queue = Array.isArray(data) ? [...data] : [data];
    while (queue.length) {
      const node = queue.shift();
      if (!node || typeof node !== "object") continue;
      if (Array.isArray(node)) {
        queue.push(...node);
        continue;
      }
      if (node.mainEntity) queue.push(node.mainEntity);
      if (node["@graph"]) queue.push(node["@graph"]);
      if (
        !(
          Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]]
        ).includes("ItemList")
      )
        continue;
      if (Number.isSafeInteger(node.numberOfItems) && node.numberOfItems >= 0)
        result.itemCount = node.numberOfItems;
      if (Array.isArray(node.itemListElement)) {
        const items = [];
        for (const element of node.itemListElement) {
          const item =
            element?.item && typeof element.item === "object"
              ? { ...element, ...element.item }
              : element;
          if (!item || typeof item !== "object") continue;
          const url = normalizeCatalogUrl(
            typeof item.url === "string"
              ? item.url
              : typeof element.item === "string"
                ? element.item
                : "",
            base,
          );
          if (!url || !classifyCatalogUrl(url)) continue;
          const entry = { url };
          if (typeof item.name === "string" && item.name)
            entry.title = item.name;
          if (typeof item.description === "string" && item.description)
            entry.description = item.description;
          const image = safeMedia(
            typeof item.image === "string" ? item.image : item.image?.url,
            base,
          );
          if (image) entry.imageUrl = image;
          items.push(entry);
        }
        result.items = items;
      }
    }
  }
  return result;
}
