import { cp, mkdir } from "node:fs/promises";

await mkdir(".bundled-runtime/docs", { recursive: true });
await cp("docs/preview.png", ".bundled-runtime/docs/preview.png");
