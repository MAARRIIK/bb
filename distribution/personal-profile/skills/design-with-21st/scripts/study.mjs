import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SECTIONS, searchRecords, shortText } from "./catalog.mjs";
import { classifyCatalogUrl, normalizeCatalogUrl } from "./parse.mjs";

const catalogFile = new URL("../assets/catalog.jsonl", import.meta.url);
const examplesFile = new URL("../assets/curated-examples.json", import.meta.url);

const help = `Read-only local study index (JSON output; no network).

node study.mjs status [--section NAME]
node study.mjs next [WORDS] [--section NAME] [--limit N]
node study.mjs find [WORDS] [--section NAME] [--limit N]

status  Count unique active catalog items with and without a study.
next    Suggest unstudied active items. Without a topic, start with CRM,
        product marketing, and analytics templates when available.
find    Search saved studies by title, URL, lesson, and purpose.
        Saved studies remain searchable after an item leaves the catalog.

Sections: ${SECTIONS.join(", ")}
Limit: 1..100 (default 5). Use --help or -h for this help.
Study note paths are relative to the skill directory.`;

function uniqueItems(records) {
  const items = new Map();
  for (const record of records) {
    if (record.kind !== "item" || record.retainedFromPrevious) continue;
    const url = normalizeCatalogUrl(record.url);
    if (!url) continue;
    const previous = items.get(url);
    items.set(url, {
      ...record,
      url,
      sections: [...new Set([...(previous?.sections ?? []), ...(record.sections ?? [])])],
    });
  }
  return [...items.values()];
}

function diversify(records, limit) {
  const remaining = [...records].sort((a, b) => a.url.localeCompare(b.url));
  const sections = new Map();
  const authors = new Map();
  const selected = [];
  const screenTopics = [
    /\b(crm|sales pipeline)\b/i,
    /\b(ai workspace|workspace saas|workflow automation|productivity|product marketing)\b/i,
    /\b(analytics|data intelligence)\b/i,
  ];
  const templateTitle = (record) => record.title.replace(/[-_]/gu, " ");
  function take(index) {
    const [record] = remaining.splice(index, 1);
    selected.push(record);
    for (const section of record.sections)
      sections.set(section, (sections.get(section) ?? 0) + 1);
    authors.set(author(record), (authors.get(author(record)) ?? 0) + 1);
  }
  const sectionCount = (record) =>
    Math.min(...record.sections.map((section) => sections.get(section) ?? 0), Infinity);
  const author = (record) => record.author ?? new URL(record.url).pathname.split("/")[1];
  for (const topic of screenTopics) {
    if (selected.length >= limit) break;
    const match = remaining.findIndex((record) =>
      record.sections.includes("templates") && topic.test(templateTitle(record))
    );
    if (match >= 0) take(match);
  }
  while (selected.length < limit && remaining.length) {
    let best = 0;
    for (let i = 1; i < remaining.length; i++) {
      const candidate = remaining[i];
      const current = remaining[best];
      if (
        sectionCount(candidate) < sectionCount(current) ||
        (sectionCount(candidate) === sectionCount(current) &&
          (authors.get(author(candidate)) ?? 0) < (authors.get(author(current)) ?? 0))
      ) best = i;
    }
    take(best);
  }
  return selected;
}

export function studyRecords(records, examples, { command, query = "", section, limit = 5 } = {}) {
  if (!["status", "next", "find"].includes(command)) throw new Error("Expected status, next, or find");
  if (section !== undefined && !SECTIONS.includes(section)) throw new Error("Invalid section");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("Limit must be 1..100");
  const studied = new Map();
  for (const example of examples) {
    const url = normalizeCatalogUrl(example.url);
    if (url && shortText(example.study?.note, 500) && shortText(example.study?.lesson, 500))
      studied.set(url, example);
  }
  const active = uniqueItems(records);
  const inSection = (record) => !section || record.sections.includes(section);
  const items = active.filter(inSection);
  if (command === "status") {
    const count = items.filter((record) => studied.has(record.url)).length;
    return { studied: count, remaining: items.length - count, total: items.length };
  }
  if (command === "next") {
    const pending = items.filter((record) => !studied.has(record.url));
    const matches = query.trim()
      ? searchRecords(pending, { query, limit })
      : diversify(pending, limit);
    return matches.map(({ title, url, sections }) => ({ title, url, sections }));
  }
  const catalog = new Map(active.map((record) => [record.url, record]));
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  return [...studied].map(([url, example]) => {
    const record = catalog.get(url);
    const classification = classifyCatalogUrl(url);
    const title = record?.title ?? example.title ?? classification?.slug?.replace(/[-_]/gu, " ") ?? url;
    const text = [title, url, example.purpose, example.study.lesson].join(" ").toLowerCase();
    return {
      title,
      url,
      sections: record?.sections ?? classification?.sections ?? [],
      purpose: shortText(example.purpose, 250),
      study: { note: shortText(example.study.note, 500), lesson: shortText(example.study.lesson, 500) },
      score: words.reduce((score, word) => score + (text.includes(word) ? 1 : 0), 0),
    };
  }).filter((record) => inSection(record) && (!words.length || record.score > 0))
    .sort((a, b) => b.score - a.score || a.url.localeCompare(b.url))
    .slice(0, limit)
    .map(({ score, ...record }) => record);
}

export async function studyCatalog(options) {
  const [catalog, curated] = await Promise.all([
    readFile(catalogFile, "utf8"),
    readFile(examplesFile, "utf8"),
  ]);
  return studyRecords(
    catalog.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line)),
    JSON.parse(curated).examples,
    options,
  );
}

function parseArgs(args) {
  const [command, ...rest] = args;
  if (!["status", "next", "find"].includes(command)) throw new Error("Expected status, next, or find; use --help");
  const options = { command };
  const words = [];
  const seen = new Set();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === "--section" || arg === "--limit") {
      if (seen.has(arg)) throw new Error(`Duplicate option: ${arg}`);
      seen.add(arg);
      const value = rest[++i];
      if (arg === "--section") {
        if (!SECTIONS.includes(value)) throw new Error(`Section must be one of: ${SECTIONS.join(", ")}`);
        options.section = value;
      } else {
        if (command === "status") throw new Error("status does not accept --limit");
        if (!/^\d+$/u.test(value ?? "") || !Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > 100)
          throw new Error("Limit must be 1..100");
        options.limit = Number(value);
      }
    } else if (arg.startsWith("-")) throw new Error(`Unknown option: ${arg}`);
    else words.push(arg);
  }
  if (command === "status" && words.length) throw new Error("status does not accept search words");
  options.query = words.join(" ");
  return options;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.includes("--help") || args.includes("-h")) console.log(help);
    else console.log(JSON.stringify(await studyCatalog(parseArgs(args)), null, 2));
  } catch (error) {
    console.error(shortText(error.message) ?? "Study index failed");
    process.exitCode = 1;
  }
}
