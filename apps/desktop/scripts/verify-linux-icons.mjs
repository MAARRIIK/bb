import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createDesktopReleaseConfig,
  resolveDesktopReleaseChannel,
} from "./desktop-release-channel.mjs";

const root = resolve(process.argv[2] ?? "/");
const config = createDesktopReleaseConfig(
  resolveDesktopReleaseChannel(process.env),
);
const desktop = await readFile(
  resolve(root, "usr/share/applications", `${config.appId}.desktop`),
  "utf8",
);
const lines = desktop.split(/\r?\n/);
assert.ok(lines.includes(`Icon=${config.linuxExecutableName}`));
assert.ok(lines.includes(`StartupWMClass=${config.appId}`));

for (const size of [16, 24, 32, 48, 64, 128, 256, 512]) {
  const name = `${size}x${size}`;
  const installed = await readFile(
    resolve(
      root,
      "usr/share/icons/hicolor",
      name,
      "apps",
      `${config.linuxExecutableName}.png`,
    ),
  );
  const expected = await readFile(
    resolve(import.meta.dirname, "..", config.linuxIconPath, `${name}.png`),
  );
  assert.deepEqual(installed, expected, `Installed ${name} application icon`);
}
console.log(
  "Installed Linux launcher and all eight application icons verified",
);
