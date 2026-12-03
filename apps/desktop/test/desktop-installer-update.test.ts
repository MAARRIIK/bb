import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { downloadDesktopInstaller } from "../src/desktop-installer-update.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

async function fixture(platform = "darwin", content = "verified installer") {
  const directory = await mkdtemp(join(tmpdir(), "installer-test-"));
  directories.push(directory);
  const mac = platform === "darwin";
  const name = `AI-0.51.4-${mac ? "arm64.dmg" : "amd64.deb"}`;
  const sha512 = createHash("sha512").update(content).digest("base64");
  const feed = {
    schemaVersion: 1,
    channel: "latest",
    platform: mac ? "macos" : "linux",
    version: "0.51.4",
    releaseDate: "2026-12-03T00:00:00.000Z",
    releaseName: "AI desktop 0.51.4",
    releaseNotes: null,
    minimumSystemVersion: null,
    files: [{ url: name, sha512, size: Buffer.byteLength(content) }],
    path: name,
    sha512,
    stagingPercentage: null,
  };
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(feed))
    .mockResolvedValueOnce(new Response(content));
  const openInstaller = vi
    .fn<(path: string) => Promise<string>>()
    .mockResolvedValue("");
  return {
    args: {
      platform,
      arch: mac ? "arm64" : "x64",
      currentVersion: "0.51.3",
      directory,
      fetchImpl,
      openInstaller,
    },
    feed,
    name,
    content,
  };
}

describe("desktop installer updates", () => {
  it.each(["darwin", "linux"])(
    "downloads and verifies the %s installer before opening it",
    async (platform) => {
      const f = await fixture(platform);
      const destination = await downloadDesktopInstaller(f.args);
      expect(await readFile(destination, "utf8")).toBe(f.content);
      expect(f.args.openInstaller).toHaveBeenCalledExactlyOnceWith(destination);
      expect(f.args.fetchImpl.mock.calls[1]?.[0]).toBe(
        "https://github.com/MAARRIIK/bb/releases/download/desktop-latest/" +
          f.name,
      );
    },
  );
  it("refuses a corrupted installer and removes it without opening", async () => {
    const f = await fixture();
    f.args.fetchImpl
      .mockReset()
      .mockResolvedValueOnce(Response.json(f.feed))
      .mockResolvedValueOnce(new Response("corrupt installer!"));
    await expect(downloadDesktopInstaller(f.args)).rejects.toThrow("checksum");
    expect(f.args.openInstaller).not.toHaveBeenCalled();
    expect(await readdir(f.args.directory)).toEqual([]);
  });
  it("refuses a missing or path-traversing installer asset", async () => {
    const f = await fixture();
    f.feed.files[0]!.url = "../" + f.name;
    f.args.fetchImpl.mockReset().mockResolvedValueOnce(Response.json(f.feed));
    await expect(downloadDesktopInstaller(f.args)).rejects.toThrow(
      "compatible installer",
    );
    expect(f.args.openInstaller).not.toHaveBeenCalled();
  });
  it("rejects older releases without downloading them", async () => {
    const f = await fixture();
    f.args.currentVersion = "0.51.5";
    await expect(downloadDesktopInstaller(f.args)).rejects.toThrow("No newer");
    expect(f.args.fetchImpl).toHaveBeenCalledOnce();
  });
  it("does not substitute an ARM installer on an Intel Mac", async () => {
    const f = await fixture();
    f.args.arch = "x64";
    await expect(downloadDesktopInstaller(f.args)).rejects.toThrow(
      "architecture",
    );
    expect(f.args.fetchImpl).not.toHaveBeenCalled();
  });
  it("reports package-manager launch errors", async () => {
    const f = await fixture("linux");
    f.args.openInstaller.mockResolvedValue("No package installer is available");
    await expect(downloadDesktopInstaller(f.args)).rejects.toThrow(
      "No package installer",
    );
    expect(await readdir(f.args.directory)).toEqual([]);
  });
});
