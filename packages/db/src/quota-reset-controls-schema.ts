import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { QuotaResetTarget, QuotaAutoPolicy } from "@bb/domain";
export const quotaAutoPolicies = sqliteTable(
  "quota_auto_policies",
  {
    owner: text("owner").primaryKey(),
    bindingId: text("binding_id").notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull(),
    record: text("record", { mode: "json" }).$type<QuotaAutoPolicy>().notNull(),
  },
  (t) => [
    index("quota_auto_policies_enabled_owner_idx").on(t.enabled, t.owner),
    index("quota_auto_policies_binding_idx").on(t.bindingId),
  ],
);
export const quotaResetDispatches = sqliteTable(
  "quota_reset_dispatches",
  {
    key: text("key").primaryKey(),
    target: text("target", { mode: "json" })
      .$type<QuotaResetTarget>()
      .notNull(),
    clientRequestId: text("client_request_id"),
  },
  (t) => [uniqueIndex("quota_reset_dispatch_client_idx").on(t.clientRequestId)],
);

export const quotaResetClientRequests = sqliteTable(
  "quota_reset_client_requests",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    target: text("target", { mode: "json" })
      .$type<QuotaResetTarget>()
      .notNull(),
  },
);
