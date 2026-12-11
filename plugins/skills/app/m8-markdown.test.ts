import { describe, expect, it } from "vitest";
import { fromMarkdown } from "mdast-util-from-markdown";
import { withoutImages } from "./markdown";

describe("skill markdown remains inert after the parser type migration", () => {
  it("defuses nested images, reference images and raw HTML", () => {
    const markdown = "**![remote](https://example.invalid/a.png)**\n\n![ref][x]\n\n[x]: https://example.invalid/b.png\n\n<img src='https://example.invalid/c.png'>";
    const safe = withoutImages(markdown);
    const types: string[] = [];
    function visit(node: { type: string; children?: readonly { type: string }[] }) {
      types.push(node.type);
      if (node.children) for (const child of node.children) visit(child);
    }
    visit(fromMarkdown(safe));
    expect(types).not.toContain("image");
    expect(types).not.toContain("imageReference");
    expect(types).not.toContain("html");
    expect(safe).toContain("remote");
    expect(safe).toContain("ref");
  });
  it("fails safely when parsing fails", () => {
    expect(withoutImages("<img src='remote'>", () => { throw new Error("parser failure"); })).toMatch(/^```/);
  });
});

