import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import type { QuotaResetRecord } from "@bb/domain";
export const quotaResetEpochs = sqliteTable("quota_reset_epochs", {
  owner: text("owner").primaryKey(),
  epoch: integer("epoch").notNull(),
  exhausted: integer("exhausted", { mode: "boolean" }).notNull(),
  observedAt: integer("observed_at").notNull(),
});
export const quotaResetOperations = sqliteTable(
  "quota_reset_operations",
  {
    id: text("id").primaryKey(),
    owner: text("owner").notNull(),
    epoch: integer("epoch").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    state: text("state").notNull(),
    updatedAt: integer("updated_at").notNull(),
    revision: integer("revision").notNull(),
    record: text("record", { mode: "json" })
      .$type<QuotaResetRecord>()
      .notNull(),
  },
  (t) => [
    index("quota_reset_state_updated_idx").on(t.state, t.updatedAt, t.id),
    uniqueIndex("quota_reset_owner_epoch_idx").on(t.owner, t.epoch),
    uniqueIndex("quota_reset_key_idx").on(t.idempotencyKey),
    index("quota_reset_owner_updated_idx").on(t.owner, t.updatedAt, t.id),
  ],
);
export const quotaResetAudit = sqliteTable(
  "quota_reset_audit",
  {
    sequence: integer("sequence").primaryKey({ autoIncrement: true }),
    operationId: text("operation_id")
      .notNull()
      .references(() => quotaResetOperations.id),
    at: integer("at").notNull(),
    event: text("event")
      .$type<"admitted" | "uncertain" | "confirmed" | "reconcile">()
      .notNull(),
  },
  (t) => [
    index("quota_reset_audit_operation_sequence_idx").on(
      t.operationId,
      t.sequence,
    ),
  ],
);
