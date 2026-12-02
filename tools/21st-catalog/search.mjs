import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SECTIONS, searchRecords, shortText } from "./catalog.mjs";

export async function searchCatalog({
  file = fileURLToPath(
    new URL(
      "../../design/reference-catalogs/21st/catalog.jsonl",
      import.meta.url,
    ),
  ),
  query = "",
  section,
  limit = 10,
  collections = false,
} = {}) {
  const records = (await readFile(file, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  return searchRecords(records, { query, section, limit, collections });
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const options = {};
    const words = [];
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "--help" || arg === "-h") {
        console.log(
          "node tools/21st-catalog/search.mjs [WORDS] [--section NAME] [--limit 10] [--file FILE] [--collections]",
        );
        process.exit(0);
      }
      if (arg === "--collections") options.collections = true;
      else if (arg === "--section") {
        const section = args[++i];
        if (!SECTIONS.includes(section)) throw new Error("Invalid section");
        options.section = section;
      } else if (arg === "--limit") {
        const value = args[++i];
        const limit = Number(value);
        if (
          !/^\d+$/u.test(value ?? "") ||
          !Number.isSafeInteger(limit) ||
          limit < 1 ||
          limit > 100
        )
          throw new Error("Limit must be 1..100");
        options.limit = limit;
      } else if (arg === "--file") {
        const file = args[++i];
        if (!file) throw new Error("Missing file");
        options.file = path.resolve(file);
      } else if (arg.startsWith("-")) throw new Error("Unknown option");
      else words.push(arg);
    }
    options.query = words.join(" ");
    const results = await searchCatalog(options);
    console.log(JSON.stringify(results, null, 2));
  } catch (error) {
    console.error(shortText(error.message) ?? "Catalog search failed");
    process.exitCode = 1;
  }
}
