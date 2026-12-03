import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir, mkdtemp, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import semver from "semver";
import { bbDesktopVersionFeedSchema } from "@bb/desktop-contract";
import { createDesktopUpdateFeedUrl } from "./desktop-update-provider.js";

export function supportsInstallerUpdate(
  platform: string,
  arch: string,
): boolean {
  return (
    (platform === "darwin" && arch === "arm64") ||
    (platform === "linux" && arch === "x64")
  );
}

export async function downloadDesktopInstaller(args: {
  platform: string;
  arch: string;
  currentVersion: string;
  directory: string;
  openInstaller: (path: string) => Promise<string>;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  if (!supportsInstallerUpdate(args.platform, args.arch)) {
    throw new Error(
      "No installer is published for this operating system and architecture.",
    );
  }
  const fetchImpl = args.fetchImpl ?? fetch;
  const platform = args.platform === "darwin" ? "macos" : "linux";
  const feedUrl = createDesktopUpdateFeedUrl(platform);
  const feedResponse = await fetchImpl(feedUrl, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!feedResponse.ok)
    throw new Error("Could not fetch the desktop release manifest.");
  const feed = bbDesktopVersionFeedSchema.parse(await feedResponse.json());
  if (
    feed.platform !== platform ||
    !semver.valid(feed.version) ||
    !semver.gt(feed.version, args.currentVersion)
  ) {
    throw new Error("No newer compatible desktop installer is available.");
  }
  const suffix = args.platform === "darwin" ? "arm64.dmg" : "amd64.deb";
  const name = `AI-${feed.version}-${suffix}`;
  const asset = feed.files.find((file) => file.url === name);
  if (!asset || asset.size <= 0 || asset.size > 1_073_741_824) {
    throw new Error("The release does not contain a compatible installer.");
  }
  const expectedHash = Buffer.from(asset.sha512, "base64");
  if (
    expectedHash.length !== 64 ||
    expectedHash.toString("base64") !== asset.sha512
  ) {
    throw new Error("The release contains an invalid installer checksum.");
  }
  const url = new URL(name, feedUrl).href;
  await mkdir(args.directory, { recursive: true });
  const directory = await mkdtemp(join(args.directory, "ai-update-"));
  const partial = join(directory, name + ".partial");
  const destination = join(directory, name);
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(600_000),
    });
    if (!response.ok || response.body === null)
      throw new Error("The installer download failed.");
    const file = await open(partial, "wx", 0o600);
    const hash = createHash("sha512");
    let size = 0;
    const reader = response.body.getReader();
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > asset.size)
          throw new Error("The installer is larger than its release manifest.");
        hash.update(chunk.value);
        await file.writeFile(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      await file.close();
    }
    if (size !== asset.size || !timingSafeEqual(hash.digest(), expectedHash)) {
      throw new Error(
        "The installer checksum does not match the release manifest.",
      );
    }
    await rename(partial, destination);
    const error = await args.openInstaller(destination);
    if (error) throw new Error(error);
    return destination;
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
