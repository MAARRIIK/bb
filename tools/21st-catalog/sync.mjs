import { readFile, writeFile, mkdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import {
  normalizeCatalogUrl,
  classifyCatalogUrl,
  parseSitemap,
  extractPageLinks,
  extractPageMetadata,
} from "./parse.mjs";
import {
  ORIGIN,
  SECTIONS,
  buildCatalog,
  summarize,
  searchRecords,
  shortText,
} from "./catalog.mjs";

const DEFAULT_OUTPUT = fileURLToPath(
  new URL("../../design/reference-catalogs/21st/", import.meta.url),
);
const MAX_BYTES = 16 * 1024 * 1024;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function robotsAllows(text, pathname) {
  const rules = [];
  let agents = [];
  let directives = false;
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.replace(/#.*/u, "").trim();
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (directives) {
        agents = [];
        directives = false;
      }
      agents.push(value.toLowerCase());
    } else if (["allow", "disallow"].includes(key)) {
      directives = true;
      if (agents.includes("*") && value)
        rules.push({ allow: key === "allow", value });
    }
  }
  const applicable = rules
    .filter((rule) => {
      const pattern = rule.value
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
        .join(".*");
      const regex = pattern.endsWith("\\$")
        ? pattern.slice(0, -2) + "$"
        : pattern;
      return new RegExp("^" + regex, "u").test(pathname);
    })
    .sort(
      (a, b) =>
        b.value.length - a.value.length || Number(b.allow) - Number(a.allow),
    );
  return applicable[0]?.allow ?? true;
}

export function createPublicFetcher({
  fetchImpl = fetch,
  delayMs = 300,
  timeoutMs = 30000,
  retries = 2,
  robots = "",
} = {}) {
  let lastRequest = 0;
  let policy = robots;
  const metrics = { requests: 0, bytes: 0 };
  async function get(input) {
    let url = normalizeCatalogUrl(input);
    if (!url || !url.startsWith(ORIGIN + "/"))
      throw new Error("Unsupported source URL");
    for (let redirects = 0; redirects < 5; redirects++) {
      if (
        new URL(url).pathname !== "/robots.txt" &&
        !robotsAllows(policy, new URL(url).pathname)
      )
        throw new Error("Disallowed by robots.txt");
      let response;
      for (let attempt = 0; attempt <= retries; attempt++) {
        await wait(Math.max(0, delayMs - (Date.now() - lastRequest)));
        lastRequest = Date.now();
        metrics.requests++;
        try {
          response = await fetchImpl(url, {
            redirect: "manual",
            signal: AbortSignal.timeout(timeoutMs),
            headers: {
              "User-Agent": "AI-IDE-ReferenceCatalog/1.0",
              Accept: "application/xml,text/html,text/plain;q=0.9",
            },
          });
        } catch {
          if (attempt === retries)
            throw new Error("Network request failed or timed out");
          await wait(500 * 2 ** attempt);
          continue;
        }
        if (
          [429, 500, 502, 503, 504].includes(response.status) &&
          attempt < retries
        ) {
          const after = response.headers.get("retry-after");
          const seconds = Number(after);
          const delay =
            after && Number.isFinite(seconds)
              ? seconds * 1000
              : 500 * 2 ** attempt;
          await response.body?.cancel();
          await wait(Math.min(10000, Math.max(delay, 500)));
          continue;
        }
        break;
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        const next = location && normalizeCatalogUrl(location, url);
        if (!next) throw new Error("Redirect left the permitted public source");
        url = next;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}`);
      }
      if (Number(response.headers.get("content-length")) > MAX_BYTES) {
        await response.body?.cancel();
        throw new Error("Source exceeds response size limit");
      }
      const chunks = [];
      let size = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > MAX_BYTES)
            throw new Error("Source exceeds response size limit");
          chunks.push(chunk);
        }
      }
      let body = Buffer.concat(chunks);
      metrics.bytes += size;
      if (body[0] === 0x1f && body[1] === 0x8b)
        body = gunzipSync(body, { maxOutputLength: MAX_BYTES });
      return { url, text: body.toString("utf8") };
    }
    throw new Error("Too many redirects");
  }
  return {
    get,
    metrics,
    setRobots: (text) => {
      policy = text;
    },
  };
}

export function validateSitemapDocument(xml) {
  if (/<!DOCTYPE|<!ENTITY/iu.test(xml))
    throw new Error("Sitemap entities are not supported");
  const clean = xml.replace(
    /<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[[^]*?\]\]>/gu,
    "",
  );
  const stack = [];
  let root = "";
  let rootClosed = false;
  let cursor = 0;
  for (const match of clean.matchAll(/<([^>]+)>/gu)) {
    if (!stack.length && clean.slice(cursor, match.index).trim())
      throw new Error("Malformed sitemap XML");
    const token = match[1];
    const name = token.match(/^\/?([A-Za-z_][\w.:-]*)(?:\s|\/|$)/u)?.[1];
    if (!name) throw new Error("Malformed sitemap XML");
    if (token.startsWith("/")) {
      if (token.trim() !== "/" + name || stack.pop() !== name)
        throw new Error("Mismatched sitemap tags");
      if (!stack.length) rootClosed = true;
    } else {
      if (!stack.length) {
        if (rootClosed || root) throw new Error("Multiple sitemap roots");
        root = name.split(":").at(-1);
      }
      if (!token.endsWith("/")) stack.push(name);
      else if (!stack.length) rootClosed = true;
    }
    cursor = match.index + match[0].length;
  }
  if (
    stack.length ||
    !rootClosed ||
    !["urlset", "sitemapindex"].includes(root) ||
    clean.slice(cursor).trim()
  )
    throw new Error("Incomplete or unsupported sitemap XML");
}

async function atomicWrite(file, text) {
  const temp = file + ".tmp-" + process.pid;
  try {
    await writeFile(temp, text);
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

async function previousRecords(output) {
  try {
    const text = await readFile(path.join(output, "catalog.jsonl"), "utf8");
    return text
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error("Existing catalog is unreadable; refusing to overwrite it");
  }
}

export async function syncCatalog({
  output = DEFAULT_OUTPUT,
  sections = SECTIONS,
  delayMs = 300,
  timeoutMs = 30000,
  retries = 2,
  maxSitemaps = 16,
  enrich = 0,
  query = "",
  fetchImpl,
  log = console.log,
} = {}) {
  const startedAt = new Date().toISOString();
  const previous = await previousRecords(output);
  const client = createPublicFetcher({
    fetchImpl,
    delayMs,
    timeoutMs,
    retries,
  });
  const observations = [];
  const sources = [];
  const errors = [];
  const pages = {};
  const robots = await client.get(ORIGIN + "/robots.txt");
  if (!/^\s*(?:user-agent|sitemap)\s*:/imu.test(robots.text))
    throw new Error("robots.txt was not a robots policy; catalog unchanged");
  client.setRobots(robots.text);
  const declaredSitemaps = [...robots.text.matchAll(/^Sitemap:\s*(\S+)/gimu)]
    .map((match) => normalizeCatalogUrl(match[1]))
    .filter(Boolean);
  const queue = declaredSitemaps.length
    ? declaredSitemaps
    : [ORIGIN + "/sitemap.xml"];
  const visited = new Set();
  while (queue.length && visited.size < maxSitemaps) {
    const url = queue.shift();
    if (visited.has(url)) continue;
    visited.add(url);
    log("Reading sitemap: " + url);
    try {
      const response = await client.get(url);
      validateSitemapDocument(response.text);
      const parsed = parseSitemap(response.text);
      if (!parsed.entries.length && !parsed.sitemaps.length)
        throw new Error("Empty sitemap document");
      for (const entry of parsed.entries)
        observations.push({
          ...entry,
          title: entry.video?.title,
          description: entry.video?.description,
          titleSource: "sitemap-video",
          source: url,
        });
      for (const child of parsed.sitemaps)
        if (!visited.has(child)) queue.push(child);
      sources.push({ url, type: "sitemap", entries: parsed.entries.length });
    } catch (error) {
      errors.push({ url, message: error.message });
    }
  }
  if (queue.length)
    errors.push({
      url: ORIGIN + "/sitemap.xml",
      message: "Sitemap traversal limit reached; remaining sources not fetched",
    });
  if (!sources.length)
    throw new Error("No sitemap could be read; existing catalog unchanged");
  for (const section of sections) {
    const url = ORIGIN + "/community/" + section;
    log("Reading section: " + section);
    try {
      const response = await client.get(url);
      const metadata = extractPageMetadata(response.text, response.url);
      const links = extractPageLinks(response.text, response.url);
      observations.push({
        url,
        title: metadata.title,
        description: metadata.description,
        previewUrl: metadata.imageUrl,
        source: url,
      });
      for (const link of links) observations.push({ url: link, source: url });
      for (const item of metadata.items ?? [])
        observations.push({
          ...item,
          previewUrl: item.imageUrl,
          titleSource: "public-jsonld",
          sections: [section],
          source: url,
        });
      pages[section] = {
        url,
        ...(Number.isSafeInteger(metadata.itemCount)
          ? { declaredItems: metadata.itemCount }
          : {}),
        visibleItems: metadata.items?.length ?? 0,
        links: links.length,
      };
      sources.push({ url, type: "section", entries: links.length });
    } catch (error) {
      errors.push({ url, message: error.message });
    }
  }
  let records = buildCatalog(observations, previous, startedAt);
  if (enrich > 0) {
    const candidates = searchRecords(
      records.filter((record) =>
        record.sections.some((section) => sections.includes(section)),
      ),
      { query, limit: enrich },
    );
    for (const record of candidates) {
      log("Reading metadata: " + record.url);
      try {
        const response = await client.get(record.url);
        const metadata = extractPageMetadata(response.text, response.url);
        observations.push({
          url: record.url,
          title: metadata.title,
          description: metadata.description,
          previewUrl: metadata.imageUrl,
          source: record.url,
          titleSource: "detail-page",
        });
      } catch (error) {
        errors.push({ url: record.url, message: error.message });
      }
    }
    records = buildCatalog(observations, previous, startedAt);
  }
  records = records.filter((record) =>
    record.sections.some((section) => sections.includes(section)),
  );
  if (
    !records.length ||
    (sections.some((section) => section !== "icons") &&
      !records.some((record) => record.kind === "item"))
  )
    throw new Error(
      "No item URLs discovered for the selected scope; existing catalog unchanged",
    );
  if (previous.length) {
    const found = new Set(records.map((record) => record.url));
    const retained = buildCatalog(
      previous
        .filter((record) => !found.has(record.url))
        .map((record) => ({ ...record, source: ORIGIN + "/sitemap.xml" })),
      previous,
      startedAt,
    );
    for (const record of retained) {
      const prior = previous.find((candidate) => candidate.url === record.url);
      records.push({
        ...record,
        lastSeen: shortText(prior?.lastSeen, 40) ?? record.lastSeen,
        ...(record.sections.some((section) => sections.includes(section)) ||
        prior?.retainedFromPrevious
          ? { retainedFromPrevious: true }
          : {}),
      });
    }
    records.sort((a, b) => a.url.localeCompare(b.url));
  }
  const manifest = {
    schemaVersion: 1,
    generatedAt: startedAt,
    scope:
      "Public sitemap URLs and selected public listing metadata; no authenticated APIs, source code, SVG bodies or media downloaded",
    status: errors.length ? "partial" : "public-sitemap-indexed",
    selectedSections: sections,
    uniqueUrls: records.length,
    items: records.filter((record) => record.kind === "item").length,
    collections: records.filter((record) => record.kind === "collection")
      .length,
    retainedUrls: records.filter((record) => record.retainedFromPrevious)
      .length,
    sections: summarize(records),
    pages,
    sources,
    errors,
    network: client.metrics,
    limitations: [
      "Counts describe published public sitemap URLs, not a guarantee of every item in the service or authenticated catalogs.",
      "Icons expose collection/filter URLs, not an enumerated list of individual icon URLs. Do not equate collection counts to the advertised icon count.",
      "Unenriched titles are derived from URLs. Only records with previews have observed preview links; visual appearance and user preference are not assessed.",
      "Legacy and author URLs may refer to the same design. This catalog deduplicates normalized URLs, not unverified semantic aliases.",
      "Previously saved URLs absent from this run are retained with retainedFromPrevious=true; search excludes them by default. Unselected sections remain unchanged.",
    ],
  };
  await mkdir(output, { recursive: true });
  await atomicWrite(
    path.join(output, "catalog.jsonl"),
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
  await atomicWrite(
    path.join(output, "links.txt"),
    records.map((record) => record.url).join("\n") + "\n",
  );
  await atomicWrite(
    path.join(output, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  return manifest;
}

export function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    const value = args[++i];
    if (value === undefined) throw new Error("Missing option value");
    if (arg === "--output") options.output = path.resolve(value);
    else if (arg === "--query") options.query = value;
    else if (arg === "--sections") {
      options.sections = [...new Set(value.split(","))];
      if (
        !options.sections.length ||
        options.sections.some((section) => !SECTIONS.includes(section))
      )
        throw new Error("Invalid section");
    } else {
      const keys = {
        "--delay-ms": ["delayMs", 100, 10000],
        "--timeout-ms": ["timeoutMs", 1000, 120000],
        "--retries": ["retries", 0, 3],
        "--max-sitemaps": ["maxSitemaps", 1, 100],
        "--enrich": ["enrich", 0, 500],
      };
      const range = keys[arg];
      const number = Number(value);
      if (
        !range ||
        !/^\d+$/u.test(value) ||
        !Number.isSafeInteger(number) ||
        number < range[1] ||
        number > range[2]
      )
        throw new Error("Invalid option or value");
      options[range[0]] = number;
    }
  }
  return options;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help)
      console.log(
        "node tools/21st-catalog/sync.mjs [--output DIR] [--sections components,themes,templates,apps,icons,video] [--enrich N] [--query WORDS] [--delay-ms 300] [--timeout-ms 30000] [--retries 2] [--max-sitemaps 16]",
      );
    else {
      const manifest = await syncCatalog(options);
      console.log(
        JSON.stringify(
          {
            status: manifest.status,
            uniqueUrls: manifest.uniqueUrls,
            sections: manifest.sections,
            errors: manifest.errors.length,
            output: options.output ?? DEFAULT_OUTPUT,
          },
          null,
          2,
        ),
      );
      if (manifest.errors.length) process.exitCode = 2;
    }
  } catch (error) {
    console.error(shortText(error.message) ?? "Catalog sync failed");
    process.exitCode = 1;
  }
}
