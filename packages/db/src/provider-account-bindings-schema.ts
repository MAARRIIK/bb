import { sql } from "drizzle-orm";
import {
  check,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type {
  ProviderAccountBindingSnapshot,
  ProviderCurrentAccountIdentity,
} from "@bb/domain";
import { hosts, threads } from "./schema.js";

export const providerAccountBindings = sqliteTable(
  "provider_account_bindings",
  {
    id: text("id").primaryKey(),
    hostId: text("host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    revision: integer("revision").notNull(),
    identity: text("identity", { mode: "json" })
      .$type<ProviderCurrentAccountIdentity>()
      .notNull(),
    identityHash: text("identity_hash").notNull(),
    revokedAt: integer("revoked_at"),
    createdAt: integer("created_at").notNull(),
  },
  (t) => [
    uniqueIndex("provider_account_bindings_active_identity_idx")
      .on(t.hostId, t.providerId, t.identityHash)
      .where(sql`${t.revokedAt} IS NULL`),
    check("provider_account_bindings_revision_check", sql`${t.revision} > 0`),
  ],
);

export const threadProviderAccountBindings = sqliteTable(
  "thread_provider_account_bindings",
  {
    threadId: text("thread_id")
      .primaryKey()
      .references(() => threads.id, { onDelete: "cascade" }),
    snapshot: text("snapshot", { mode: "json" })
      .$type<ProviderAccountBindingSnapshot>()
      .notNull(),
    createdAt: integer("created_at").notNull(),
  },
);

export const providerAccountProfileRevocations = sqliteTable(
  "provider_account_profile_revocations",
  {
    hostId: text("host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "cascade" }),
    providerId: text("provider_id").notNull(),
    profileId: text("profile_id").notNull(),
    requestedAt: integer("requested_at").notNull(),
    appliedAt: integer("applied_at"),
  },
  (t) => [
    primaryKey({ columns: [t.hostId, t.providerId, t.profileId] }),
    check(
      "provider_account_profile_revocations_time_check",
      sql`${t.requestedAt} >= 0 AND (${t.appliedAt} IS NULL OR ${t.appliedAt} >= ${t.requestedAt})`,
    ),
  ],
);
