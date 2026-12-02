import { createHash } from "node:crypto";
import { normalizeCatalogUrl, classifyCatalogUrl } from "./parse.mjs";

export const SECTIONS = [
  "components",
  "themes",
  "templates",
  "apps",
  "icons",
  "video",
];
export const ORIGIN = "https://21st.dev";

export function publicMediaUrl(value) {
  if (typeof value !== "string" || value.length > 3000) return undefined;
  try {
    const url = new URL(value, ORIGIN);
    if (url.protocol !== "https:" || url.username || url.password)
      return undefined;
    for (const key of [...url.searchParams.keys()]) {
      if (
        ![
          "w",
          "h",
          "width",
          "height",
          "quality",
          "format",
          "fit",
          "dpr",
        ].includes(key)
      )
        url.searchParams.delete(key);
    }
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

export function shortText(value, maxLength = 1000) {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/gu, " ").trim();
  if (
    /(?:api[_-]?key|access[_-]?token|authorization|installCommand)["\x27]?\s*[:=]/iu.test(
      text,
    )
  )
    return undefined;
  return text ? text.slice(0, maxLength) : undefined;
}

export function buildCatalog(
  observations,
  previous = [],
  now = new Date().toISOString(),
) {
  const old = new Map(
    previous
      .filter((x) => x && typeof x.url === "string")
      .map((x) => [x.url, x]),
  );
  const records = new Map();
  for (const observation of observations) {
    const url = normalizeCatalogUrl(observation.url);
    const classification = url && classifyCatalogUrl(url);
    if (!classification) continue;
    const existing = records.get(url);
    const prior = old.get(url);
    const title = shortText(observation.title, 250);
    const sections = new Set([
      ...(existing?.sections ?? []),
      ...classification.sections,
    ]);
    if (observation.video) sections.add("video");
    for (const section of observation.sections ?? [])
      if (SECTIONS.includes(section)) sections.add(section);
    const slug =
      classification.slug ??
      new URL(url).pathname.split("/").filter(Boolean).at(-1);
    const sources = new Set(existing?.sources ?? []);
    const source = normalizeCatalogUrl(observation.source);
    if (source) sources.add(source);
    const record = {
      id: createHash("sha256").update(url).digest("hex").slice(0, 20),
      url,
      kind: classification.kind,
      sections: [...sections].sort(),
      title:
        title ??
        existing?.title ??
        shortText(prior?.title, 250) ??
        slug.replace(/[-_]/gu, " "),
      titleSource: title
        ? (observation.titleSource ?? "public-page")
        : (existing?.titleSource ??
          shortText(prior?.titleSource, 40) ??
          "url-slug"),
      firstSeen: shortText(prior?.firstSeen, 40) ?? now,
      lastSeen: now,
      sources: [...sources].sort(),
    };
    if (classification.author) record.author = classification.author;
    const description = shortText(
      observation.description ?? existing?.description ?? prior?.description,
    );
    if (description) record.description = description;
    const preview = publicMediaUrl(
      observation.previewUrl ??
        observation.video?.thumbnailUrl ??
        existing?.previewUrl ??
        prior?.previewUrl,
    );
    if (preview) record.previewUrl = preview;
    const lastModified = shortText(
      observation.lastModified ?? existing?.lastModified,
      50,
    );
    if (lastModified) record.lastModified = lastModified;
    const video = observation.video ?? existing?.video;
    if (video) {
      record.video = {};
      const contentUrl = publicMediaUrl(video.contentUrl);
      if (contentUrl) record.video.contentUrl = contentUrl;
      if (Number.isFinite(video.durationSeconds))
        record.video.durationSeconds = video.durationSeconds;
      const publishedAt = shortText(video.publishedAt, 50);
      if (publishedAt) record.video.publishedAt = publishedAt;
    }
    records.set(url, record);
  }
  return [...records.values()].sort((a, b) => a.url.localeCompare(b.url));
}

export function summarize(records) {
  return Object.fromEntries(
    SECTIONS.map((section) => {
      const selected = records.filter((record) =>
        record.sections.includes(section),
      );
      return [
        section,
        {
          items: selected.filter((record) => record.kind === "item").length,
          collections: selected.filter((record) => record.kind === "collection")
            .length,
          withPreview: selected.filter((record) => record.previewUrl).length,
        },
      ];
    }),
  );
}

export function searchRecords(
  records,
  { query = "", section, limit = 10, collections = false } = {},
) {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  return records
    .filter(
      (record) =>
        !record.retainedFromPrevious &&
        (collections || record.kind === "item") &&
        (!section || record.sections.includes(section)),
    )
    .map((record) => {
      const title = record.title.toLowerCase();
      const text = [record.url, record.description ?? "", record.author ?? ""]
        .join(" ")
        .toLowerCase();
      const score = words.reduce(
        (sum, word) =>
          sum + (title.includes(word) ? 5 : text.includes(word) ? 1 : 0),
        0,
      );
      return { record, score };
    })
    .filter(({ score }) => !words.length || score > 0)
    .sort(
      (a, b) => b.score - a.score || a.record.url.localeCompare(b.record.url),
    )
    .slice(0, limit)
    .map(({ record }) => record);
}
