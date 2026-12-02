import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";

const usage = "node find-tools.mjs [keywords] [--type skill|mcp] [--limit 1..50] [--lessons] [--stats]";
try {
  const { values, positionals } = parseArgs({
    options: {
      type: { type: "string" },
      limit: { type: "string", default: "5" },
      stats: { type: "boolean" },
      lessons: { type: "boolean" },
      help: { type: "boolean" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(usage);
  } else {
    const limit = Number(values.limit);
    if (!/^\d+$/.test(values.limit) || limit < 1 || limit > 50)
      throw new Error("limit must be 1..50");
    if (values.type && !["skill", "mcp"].includes(values.type))
      throw new Error("type must be skill or mcp");
    const file = new URL("../assets/design-tools.json", import.meta.url);
    const catalog = JSON.parse(await readFile(file, "utf8"));
    if (values.stats) {
      console.log(JSON.stringify(catalog.summary, null, 2));
    } else {
      const words = positionals.join(" ").toLowerCase().split(/\s+/).filter(Boolean);
      let items = catalog.items;
      if (values.lessons) {
        const studyFile = new URL("../assets/design-study.json", import.meta.url);
        const study = JSON.parse(await readFile(studyFile, "utf8"));
        items = items.filter(item => study[item.url]?.decision === "use")
          .map(item => ({ ...item, study: study[item.url] }));
      }
      const matches = items.filter((item) => {
        if (values.type && item.type !== values.type) return false;
        const text = [item.name, item.repo, item.path, item.topic, item.study?.lesson, item.study?.check].join(" ").toLowerCase();
        return words.every((word) => text.includes(word));
      });
      // Stars apply to a repository. Interleave repositories so large skill packs
      // don't occupy every result for a broad query.
      const groups = new Map();
      for (const item of matches.sort((a, b) => b.stars - a.stars || a.name.localeCompare(b.name))) {
        if (!groups.has(item.repo)) groups.set(item.repo, []);
        groups.get(item.repo).push(item);
      }
      const result = [];
      while (groups.size && result.length < limit) {
        for (const [repo, items] of groups) {
          result.push(items.shift());
          if (!items.length) groups.delete(repo);
          if (result.length >= limit) break;
        }
      }
      console.log(JSON.stringify({ total: matches.length, items: result }, null, 2));
    }
  }
} catch (error) {
  console.error(error.message + "\n" + usage);
  process.exitCode = 1;
}
