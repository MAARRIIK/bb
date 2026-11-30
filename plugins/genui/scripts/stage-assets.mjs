import { cp, mkdir } from "node:fs/promises";

await mkdir(".bundled-runtime/assets", { recursive: true });
await cp("assets/fonts", ".bundled-runtime/assets/fonts", { recursive: true });
await cp("gallery", ".bundled-runtime/gallery", { recursive: true });
