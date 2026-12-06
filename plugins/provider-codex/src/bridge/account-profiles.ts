import { createHash, randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  realpath,
  stat,
} from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { JsonValue } from "@get-bb/plugin-sdk";

import { experimental_providerAccountProfileIdSchema as profileIdSchema } from "@get-bb/plugin-sdk/provider-bridge";

const registrySchema = z.strictObject({
  version: z.literal(1),
  registryId: z.string().uuid(),
});
const directorySchema = z.strictObject({
  device: z.string().regex(/^\d+$/u),
  inode: z.string().regex(/^\d+$/u),
  uid: z.string().regex(/^\d+$/u),
});
const profileSchema = z.strictObject({
  version: z.literal(1),
  registryId: z.string().uuid(),
  profileId: profileIdSchema,
  canonicalHome: z.string().min(1),
  directory: directorySchema,
});
const homeClaimSchema = z.strictObject({
  version: z.literal(1),
  registryId: z.string().uuid(),
  profileId: profileIdSchema,
});
const ownerSchema = z.strictObject({
  accountId: z.string().min(1).max(256),
  userId: z.string().min(1).max(256),
});
const ownerClaimSchema = z.strictObject({
  version: z.literal(1),
  registryId: z.string().uuid(),
  profileId: profileIdSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  ownerHash: z.string().regex(/^[a-f0-9]{64}$/u),
});
const provedOwnerSchema = z.strictObject({
  version: z.literal(1),
  registryId: z.string().uuid(),
  profileId: profileIdSchema,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  owner: ownerSchema,
});
const revokedSchema = z.strictObject({
  version: z.literal(1),
  registryId: z.string().uuid(),
  profileId: profileIdSchema,
});

type RegisteredProfile = z.infer<typeof profileSchema>;
type DirectoryIdentity = z.infer<typeof directorySchema>;
type ProvedOwner = z.infer<typeof ownerSchema>;
type ProfileErrorCode =
  | "profile_claimed"
  | "profile_auth_present"
  | "profile_unavailable"
  | "profile_collision"
  | "profile_changed"
  | "profile_revoked"
  | "profile_owner_changed"
  | "profile_owner_unavailable"
  | "profile_registry_incomplete"
  | "profile_registry_unavailable";

export class CodexAccountProfileError extends Error {
  constructor(readonly code: ProfileErrorCode) {
    super(`Codex account profile: ${code}`);
    this.name = "CodexAccountProfileError";
  }
}

function hasFsCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === code
  );
}

function digest(value: JsonValue): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

async function readValue<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return schema.parse(parsed);
  } catch {
    throw new CodexAccountProfileError("profile_registry_unavailable");
  }
}

async function insertExclusive(path: string, value: object): Promise<boolean> {
  try {
    const handle = await open(path, "wx", 0o600);
    try {
      await handle.writeFile(JSON.stringify(value) + "\n", "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    const directory = await open(dirname(path), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return true;
  } catch (error) {
    if (hasFsCode(error, "EEXIST")) return false;
    throw new CodexAccountProfileError("profile_registry_unavailable");
  }
}

async function directoryIdentity(home: string): Promise<DirectoryIdentity> {
  try {
    const directory = await stat(home, { bigint: true });
    if (!directory.isDirectory() || directory.ino === 0n)
      throw new Error("unavailable");
    return {
      device: directory.dev.toString(),
      inode: directory.ino.toString(),
      uid: directory.uid.toString(),
    };
  } catch {
    throw new CodexAccountProfileError("profile_unavailable");
  }
}

function profileFingerprint(profile: RegisteredProfile): string {
  return digest([
    "codex-registered-home-v1",
    profile.registryId,
    profile.profileId,
    profile.canonicalHome,
    profile.directory,
  ]);
}

function sameDirectory(
  left: DirectoryIdentity,
  right: DirectoryIdentity,
): boolean {
  return (
    left.device === right.device &&
    left.inode === right.inode &&
    left.uid === right.uid
  );
}

export interface ResolvedCodexAccountProfile {
  readonly canonicalHome: string;
  readonly profile: {
    readonly kind: "registered";
    readonly profileId: string;
    readonly fingerprint: string;
  };
  assertCurrent(): Promise<void>;
  assertUnclaimed(): Promise<void>;
  assertAuthAbsent(): Promise<void>;
  bindProvedOwner(owner: ProvedOwner): Promise<void>;
  assertProvedOwner(owner: ProvedOwner): Promise<void>;
}

export class CodexAccountProfileRegistry {
  private constructor(
    private readonly root: string,
    private readonly registryId: string,
  ) {}

  static async open(dataDir: string): Promise<CodexAccountProfileRegistry> {
    if (!isAbsolute(dataDir))
      throw new CodexAccountProfileError("profile_registry_unavailable");
    try {
      const root = join(await realpath(dataDir), "account-profiles", "v1");
      for (const directory of [
        root,
        join(root, "profiles"),
        join(root, "homes"),
        join(root, "owners"),
        join(root, "owner-claims"),
        join(root, "revoked"),
        join(root, "native-homes"),
      ])
        await mkdir(directory, { recursive: true, mode: 0o700 });
      if ((await realpath(root)) !== root)
        throw new CodexAccountProfileError("profile_registry_unavailable");
      await insertExclusive(join(root, "registry.json"), {
        version: 1,
        registryId: randomUUID(),
      });
      const registry = await readValue(
        join(root, "registry.json"),
        registrySchema,
      );
      return new CodexAccountProfileRegistry(root, registry.registryId);
    } catch (error) {
      if (error instanceof CodexAccountProfileError) throw error;
      throw new CodexAccountProfileError("profile_registry_unavailable");
    }
  }

  private async assertRegistry(): Promise<void> {
    try {
      if ((await realpath(this.root)) !== this.root) throw new Error("changed");
    } catch {
      throw new CodexAccountProfileError("profile_registry_unavailable");
    }
    const registry = await readValue(
      join(this.root, "registry.json"),
      registrySchema,
    );
    if (registry.registryId !== this.registryId)
      throw new CodexAccountProfileError("profile_registry_unavailable");
  }

  private profilePath(profileId: string): string {
    if (!profileIdSchema.safeParse(profileId).success)
      throw new CodexAccountProfileError("profile_unavailable");
    return join(this.root, "profiles", profileId + ".json");
  }

  private homePath(directory: DirectoryIdentity): string {
    return join(
      this.root,
      "homes",
      digest([directory.device, directory.inode]) + ".json",
    );
  }

  private async readProfile(profileId: string): Promise<RegisteredProfile> {
    await this.assertRegistry();
    const profile = await readValue(this.profilePath(profileId), profileSchema);
    if (
      profile.registryId !== this.registryId ||
      profile.profileId !== profileId ||
      !isAbsolute(profile.canonicalHome)
    )
      throw new CodexAccountProfileError("profile_registry_unavailable");
    const claim = await readValue(
      this.homePath(profile.directory),
      homeClaimSchema,
    );
    if (
      claim.registryId !== this.registryId ||
      claim.profileId !== profile.profileId
    )
      throw new CodexAccountProfileError("profile_registry_incomplete");
    try {
      await readFile(join(this.root, "revoked", profileId + ".json"), "utf8");
    } catch (error) {
      if (hasFsCode(error, "ENOENT")) return profile;
      throw new CodexAccountProfileError("profile_registry_unavailable");
    }
    throw new CodexAccountProfileError("profile_revoked");
  }

  private async assertProfile(profile: RegisteredProfile): Promise<void> {
    const current = await this.readProfile(profile.profileId);
    if (profileFingerprint(current) !== profileFingerprint(profile))
      throw new CodexAccountProfileError("profile_changed");
    let home: string;
    try {
      home = await realpath(profile.canonicalHome);
    } catch {
      throw new CodexAccountProfileError("profile_unavailable");
    }
    if (
      home !== profile.canonicalHome ||
      !sameDirectory(await directoryIdentity(home), profile.directory)
    )
      throw new CodexAccountProfileError("profile_changed");
    await this.assertRegistry();
  }

  async createProfile(): Promise<{ profileId: string }> {
    await this.assertRegistry();
    const profileId = "profile_" + randomUUID();
    const home = join(this.root, "native-homes", profileId);
    try {
      await mkdir(home, { mode: 0o700 });
    } catch {
      throw new CodexAccountProfileError("profile_registry_unavailable");
    }
    let canonicalHome: string;
    try {
      canonicalHome = await realpath(home);
    } catch {
      throw new CodexAccountProfileError("profile_unavailable");
    }
    if (canonicalHome !== home)
      throw new CodexAccountProfileError("profile_collision");
    const directory = await directoryIdentity(canonicalHome);
    const claim = {
      version: 1 as const,
      registryId: this.registryId,
      profileId,
    };
    if (!(await insertExclusive(this.homePath(directory), claim)))
      throw new CodexAccountProfileError("profile_collision");
    const profile: RegisteredProfile = { ...claim, canonicalHome, directory };
    if (!(await insertExclusive(this.profilePath(profileId), profile)))
      throw new CodexAccountProfileError("profile_registry_incomplete");
    await this.assertProfile(profile);
    return { profileId };
  }

  async list(): Promise<
    Array<{
      profileId: string;
      state: "registered" | "unavailable" | "revoked";
    }>
  > {
    await this.assertRegistry();
    let names: string[];
    try {
      names = await readdir(join(this.root, "profiles"));
    } catch {
      throw new CodexAccountProfileError("profile_registry_unavailable");
    }
    const entries = [];
    for (const name of names.sort()) {
      const profileId = name.endsWith(".json") ? name.slice(0, -5) : "";
      if (!profileIdSchema.safeParse(profileId).success)
        throw new CodexAccountProfileError("profile_registry_unavailable");
      try {
        const profile = await this.readProfile(profileId);
        await this.assertProfile(profile);
        await this.readOwnerMetadata(profile);
        entries.push({ profileId, state: "registered" as const });
      } catch (error) {
        entries.push({
          profileId,
          state:
            error instanceof CodexAccountProfileError &&
            error.code === "profile_revoked"
              ? ("revoked" as const)
              : ("unavailable" as const),
        });
      }
    }
    return entries;
  }

  async resolve(profileId: string): Promise<ResolvedCodexAccountProfile> {
    const profile = await this.readProfile(profileId);
    await this.assertProfile(profile);
    await this.readOwnerMetadata(profile);
    const fingerprint = profileFingerprint(profile);
    return Object.freeze({
      canonicalHome: profile.canonicalHome,
      profile: Object.freeze({
        kind: "registered" as const,
        profileId,
        fingerprint,
      }),
      assertCurrent: async () => {
        await this.assertProfile(profile);
        await this.readOwnerMetadata(profile);
      },
      assertUnclaimed: async () => {
        await this.assertProfile(profile);
        if ((await this.readOwnerMetadata(profile)) !== null)
          throw new CodexAccountProfileError("profile_claimed");
        await this.assertProfile(profile);
        if ((await this.readOwnerMetadata(profile)) !== null)
          throw new CodexAccountProfileError("profile_claimed");
      },
      assertAuthAbsent: async () => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          await this.assertProfile(profile);
          try {
            await lstat(join(profile.canonicalHome, "auth.json"));
          } catch (error) {
            if (hasFsCode(error, "ENOENT")) continue;
            throw new CodexAccountProfileError("profile_unavailable");
          }
          throw new CodexAccountProfileError("profile_auth_present");
        }
      },
      assertProvedOwner: (owner: ProvedOwner) =>
        this.assertProvedOwner(profile, owner),
      bindProvedOwner: async (owner: ProvedOwner) => {
        const parsed = ownerSchema.safeParse(owner);
        if (!parsed.success)
          throw new CodexAccountProfileError("profile_owner_changed");
        await this.assertProfile(profile);
        const ownerHash = digest([parsed.data.accountId, parsed.data.userId]);
        const claimPath = join(this.root, "owner-claims", profileId + ".json");
        const created = await insertExclusive(claimPath, {
          version: 1,
          registryId: this.registryId,
          profileId,
          fingerprint,
          ownerHash,
        });
        const claim = await this.readOwnerClaim(profile);
        if (claim.ownerHash !== ownerHash)
          throw new CodexAccountProfileError("profile_owner_changed");
        if (created)
          await insertExclusive(
            join(this.root, "owners", profileId + ".json"),
            {
              version: 1,
              registryId: this.registryId,
              profileId,
              fingerprint,
              owner: parsed.data,
            },
          );
        await this.assertProvedOwner(profile, parsed.data);
      },
    });
  }

  private async readOwnerMetadata(
    profile: RegisteredProfile,
  ): Promise<z.infer<typeof provedOwnerSchema> | null> {
    try {
      await readFile(
        join(this.root, "owner-claims", profile.profileId + ".json"),
        "utf8",
      );
    } catch (error) {
      if (!hasFsCode(error, "ENOENT"))
        throw new CodexAccountProfileError("profile_owner_unavailable");
      try {
        await readFile(
          join(this.root, "owners", profile.profileId + ".json"),
          "utf8",
        );
      } catch (ownerError) {
        if (hasFsCode(ownerError, "ENOENT")) return null;
      }
      throw new CodexAccountProfileError("profile_owner_unavailable");
    }
    const claim = await this.readOwnerClaim(profile);
    let recorded: z.infer<typeof provedOwnerSchema>;
    try {
      recorded = await readValue(
        join(this.root, "owners", profile.profileId + ".json"),
        provedOwnerSchema,
      );
    } catch {
      throw new CodexAccountProfileError("profile_owner_unavailable");
    }
    if (
      recorded.registryId !== this.registryId ||
      recorded.profileId !== profile.profileId ||
      recorded.fingerprint !== profileFingerprint(profile) ||
      claim.ownerHash !==
        digest([recorded.owner.accountId, recorded.owner.userId])
    )
      throw new CodexAccountProfileError("profile_owner_unavailable");
    return recorded;
  }

  private async readOwnerClaim(profile: RegisteredProfile) {
    try {
      const claim = await readValue(
        join(this.root, "owner-claims", profile.profileId + ".json"),
        ownerClaimSchema,
      );
      if (
        claim.registryId !== this.registryId ||
        claim.profileId !== profile.profileId ||
        claim.fingerprint !== profileFingerprint(profile)
      )
        throw new Error("changed");
      return claim;
    } catch {
      throw new CodexAccountProfileError("profile_owner_unavailable");
    }
  }

  private async assertProvedOwner(
    profile: RegisteredProfile,
    owner: ProvedOwner,
  ): Promise<void> {
    await this.assertProfile(profile);
    const parsed = ownerSchema.safeParse(owner);
    if (!parsed.success)
      throw new CodexAccountProfileError("profile_owner_changed");
    const recorded = await this.readOwnerMetadata(profile);
    if (recorded === null)
      throw new CodexAccountProfileError("profile_owner_unavailable");
    if (
      recorded.owner.accountId !== parsed.data.accountId ||
      recorded.owner.userId !== parsed.data.userId
    )
      throw new CodexAccountProfileError("profile_owner_changed");
    await this.assertProfile(profile);
  }

  async revoke(profileId: string): Promise<void> {
    try {
      await this.readProfile(profileId);
    } catch (error) {
      if (
        error instanceof CodexAccountProfileError &&
        error.code === "profile_revoked"
      )
        return;
      throw error;
    }
    await insertExclusive(join(this.root, "revoked", profileId + ".json"), {
      version: 1,
      registryId: this.registryId,
      profileId,
    });
    await readValue(
      join(this.root, "revoked", profileId + ".json"),
      revokedSchema,
    );
  }
}
