import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { hosts, providerAccountBindings } from "./schema.js";

export const providerAccountProfileAuthPhaseValues = [
  "preparing",
  "reserved",
  "dispatching",
  "starting",
  "waiting",
  "closing",
  "awaiting_capture",
  "capturing",
  "captured",
  "logged_out",
  "cancelled",
  "expired",
  "failed",
  "uncertain",
] as const;
export const providerAccountProfileAuthNativeStateValues = [
  "starting",
  "waiting",
  "closing",
  "awaiting_capture",
  "logged_out",
  "cancelled",
  "expired",
  "failed",
  "interrupted",
] as const;
export const providerAccountProfileAuthReasonValues = [
  "invalid",
  "conflict",
  "interrupted",
  "profile_busy",
  "profile_unavailable",
  "unsupported",
  "expired",
  "cancelled",
  "native_failed",
  "quiescence_unknown",
  "server_restart",
  "deadline_expired",
  "capture_lease_expired",
  "transport_uncertain",
  "not_dispatched",
  "context_changed",
  "revoked",
] as const;

export const providerAccountProfileAuthRuns = sqliteTable(
  "provider_account_profile_auth_runs",
  {
    runId: text("run_id").primaryKey(),
    operation: text("operation", { enum: ["sign-in", "logout"] })
      .notNull()
      .default("sign-in"),
    hostId: text("host_id")
      .notNull()
      .references(() => hosts.id, { onDelete: "restrict" }),
    providerId: text("provider_id").notNull(),
    profileId: text("profile_id").notNull(),
    projectId: text("project_id").notNull(),
    environmentId: text("environment_id").notNull(),
    clientRequestId: text("client_request_id").notNull(),
    requestHash: text("request_hash").notNull(),
    generation: integer("generation").notNull(),
    hostSessionId: text("host_session_id").notNull(),
    bridgeEpoch: text("bridge_epoch"),
    profileFingerprint: text("profile_fingerprint"),
    ownerServerEpoch: text("owner_server_epoch").notNull(),
    contextDispatchClaimedAt: integer("context_dispatch_claimed_at"),
    keeperAttemptPin: text("keeper_attempt_pin"),
    keeperLeasePin: text("keeper_lease_pin"),
    keeperBindingIntent: text("keeper_binding_intent"),
    keeperBindingAck: text("keeper_binding_ack"),
    keeperCleanupClaim: text("keeper_cleanup_claim"),
    keeperRetirementProof: text("keeper_retirement_proof"),
    keeperRenewalGrant: text("keeper_renewal_grant"),
    keeperResourceAckAt: integer("keeper_resource_ack_at"),

    phase: text("phase", {
      enum: providerAccountProfileAuthPhaseValues,
    }).notNull(),
    nativeState: text("native_state", {
      enum: providerAccountProfileAuthNativeStateValues,
    }),
    reason: text("reason", { enum: providerAccountProfileAuthReasonValues }),
    deadlineAt: integer("deadline_at").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
    dispatchClaimedAt: integer("dispatch_claimed_at"),
    quiescentAt: integer("quiescent_at"),
    finishedAt: integer("finished_at"),
    cancelRequestedAt: integer("cancel_requested_at"),
    captureClaimToken: text("capture_claim_token"),
    captureLeaseUntil: integer("capture_lease_until"),
    capturedBindingId: text("captured_binding_id").references(
      () => providerAccountBindings.id,
      {
        onDelete: "restrict",
      },
    ),
    releasedAt: integer("released_at"),
  },
  (t) => [
    check(
      "provider_profile_auth_operation_check",
      sql`${t.operation} IN ('sign-in','logout') AND (${t.phase} <> 'logged_out' OR ${t.operation} = 'logout') AND (${t.nativeState} IS NULL OR ${t.nativeState} <> 'logged_out' OR ${t.operation} = 'logout') AND (${t.operation} <> 'logout' OR ${t.phase} NOT IN ('awaiting_capture','capturing','captured'))`,
    ),
    uniqueIndex("provider_profile_auth_client_idx").on(
      t.hostId,
      t.providerId,
      t.profileId,
      t.clientRequestId,
    ),
    uniqueIndex("provider_profile_auth_generation_idx").on(
      t.hostId,
      t.providerId,
      t.profileId,
      t.generation,
    ),
    uniqueIndex("provider_profile_auth_lock_idx")
      .on(t.hostId, t.providerId, t.profileId)
      .where(sql`${t.releasedAt} IS NULL`),
    index("provider_profile_auth_repair_idx").on(
      t.ownerServerEpoch,
      t.releasedAt,
      t.deadlineAt,
      t.updatedAt,
    ),
    index("provider_profile_auth_capture_lease_idx")
      .on(t.captureLeaseUntil)
      .where(
        sql`${t.releasedAt} IS NULL AND ${t.captureClaimToken} IS NOT NULL`,
      ),
    check(
      "provider_profile_auth_phase_check",
      sql`${t.phase} IN ('preparing','reserved','dispatching','starting','waiting','closing','awaiting_capture','capturing','captured','logged_out','cancelled','expired','failed','uncertain')`,
    ),
    check(
      "provider_profile_auth_native_state_check",
      sql`${t.nativeState} IS NULL OR ${t.nativeState} IN ('starting','waiting','closing','awaiting_capture','logged_out','cancelled','expired','failed','interrupted')`,
    ),
    check(
      "provider_profile_auth_reason_check",
      sql`${t.reason} IS NULL OR ${t.reason} IN ('invalid','conflict','interrupted','profile_busy','profile_unavailable','unsupported','expired','cancelled','native_failed','quiescence_unknown','server_restart','deadline_expired','capture_lease_expired','transport_uncertain','not_dispatched','context_changed','revoked')`,
    ),
    check("provider_profile_auth_generation_check", sql`${t.generation} > 0`),
    check(
      "provider_profile_auth_context_dispatch_check",
      sql`${t.contextDispatchClaimedAt} IS NULL OR (${t.keeperAttemptPin} IS NOT NULL AND ${t.contextDispatchClaimedAt} BETWEEN ${t.createdAt} AND ${t.updatedAt})`,
    ),
    check(
      "provider_profile_auth_keeper_membership_check",
      sql`(${t.keeperLeasePin} IS NULL OR (${t.keeperAttemptPin} IS NOT NULL AND ${t.contextDispatchClaimedAt} IS NOT NULL)) AND (${t.keeperBindingIntent} IS NULL OR (${t.keeperLeasePin} IS NOT NULL AND ${t.bridgeEpoch} IS NOT NULL AND ${t.profileFingerprint} IS NOT NULL AND ${t.dispatchClaimedAt} IS NOT NULL)) AND (${t.keeperBindingAck} IS NULL OR ${t.keeperBindingIntent} IS NOT NULL) AND (${t.keeperCleanupClaim} IS NULL OR ${t.keeperLeasePin} IS NOT NULL) AND (${t.keeperRetirementProof} IS NULL OR ${t.keeperLeasePin} IS NOT NULL) AND (${t.keeperRenewalGrant} IS NULL OR (${t.keeperRetirementProof} IS NOT NULL AND ${t.releasedAt} IS NOT NULL))`,
    ),
    check(
      "provider_profile_auth_keeper_resource_ack_check",
      sql`${t.keeperResourceAckAt} IS NULL OR (${t.keeperRetirementProof} IS NOT NULL AND ${t.keeperLeasePin} IS NOT NULL AND ${t.keeperResourceAckAt} >= ${t.createdAt})`,
    ),
    check(
      "provider_profile_auth_keeper_attempt_pin_json_check",
      sql`${t.keeperAttemptPin} IS NULL OR CASE WHEN json_valid(${t.keeperAttemptPin}) THEN json_type(${t.keeperAttemptPin}) = 'object' AND length(${t.keeperAttemptPin}) <= 32768 ELSE 0 END`,
    ),
    check(
      "provider_profile_auth_keeper_lease_pin_json_check",
      sql`${t.keeperLeasePin} IS NULL OR CASE WHEN json_valid(${t.keeperLeasePin}) THEN json_type(${t.keeperLeasePin}) = 'object' AND length(${t.keeperLeasePin}) <= 32768 ELSE 0 END`,
    ),
    check(
      "provider_profile_auth_keeper_binding_intent_json_check",
      sql`${t.keeperBindingIntent} IS NULL OR CASE WHEN json_valid(${t.keeperBindingIntent}) THEN json_type(${t.keeperBindingIntent}) = 'object' AND length(${t.keeperBindingIntent}) <= 32768 ELSE 0 END`,
    ),
    check(
      "provider_profile_auth_keeper_binding_ack_json_check",
      sql`${t.keeperBindingAck} IS NULL OR CASE WHEN json_valid(${t.keeperBindingAck}) THEN json_type(${t.keeperBindingAck}) = 'object' AND length(${t.keeperBindingAck}) <= 32768 ELSE 0 END`,
    ),
    check(
      "provider_profile_auth_keeper_cleanup_claim_json_check",
      sql`${t.keeperCleanupClaim} IS NULL OR CASE WHEN json_valid(${t.keeperCleanupClaim}) THEN json_type(${t.keeperCleanupClaim}) = 'object' AND length(${t.keeperCleanupClaim}) <= 32768 ELSE 0 END`,
    ),
    check(
      "provider_profile_auth_keeper_retirement_proof_json_check",
      sql`${t.keeperRetirementProof} IS NULL OR CASE WHEN json_valid(${t.keeperRetirementProof}) THEN json_type(${t.keeperRetirementProof}) = 'object' AND length(${t.keeperRetirementProof}) <= 32768 ELSE 0 END`,
    ),
    check(
      "provider_profile_auth_keeper_renewal_grant_json_check",
      sql`${t.keeperRenewalGrant} IS NULL OR CASE WHEN json_valid(${t.keeperRenewalGrant}) THEN json_type(${t.keeperRenewalGrant}) = 'object' AND length(${t.keeperRenewalGrant}) <= 32768 ELSE 0 END`,
    ),

    check(
      "provider_profile_auth_context_check",
      sql`(${t.bridgeEpoch} IS NULL AND ${t.profileFingerprint} IS NULL AND ${t.phase} IN ('preparing','failed','closing','uncertain','cancelled')) OR (${t.bridgeEpoch} IS NOT NULL AND ${t.profileFingerprint} IS NOT NULL)`,
    ),
    check(
      "provider_profile_auth_capture_check",
      sql`(${t.phase} <> 'capturing' AND ${t.captureClaimToken} IS NULL AND ${t.captureLeaseUntil} IS NULL) OR (${t.phase} = 'capturing' AND ${t.captureClaimToken} IS NOT NULL AND ${t.captureLeaseUntil} IS NOT NULL AND ${t.quiescentAt} IS NOT NULL AND ${t.cancelRequestedAt} IS NULL AND ${t.releasedAt} IS NULL)`,
    ),
    check(
      "provider_profile_auth_release_check",
      sql`${t.releasedAt} IS NULL OR (${t.phase} IN ('captured','logged_out','cancelled','expired','failed') AND ${t.quiescentAt} IS NOT NULL AND ${t.finishedAt} IS NOT NULL)`,
    ),
    check(
      "provider_profile_auth_captured_check",
      sql`(${t.phase} = 'captured' AND ${t.capturedBindingId} IS NOT NULL AND ${t.releasedAt} IS NOT NULL) OR (${t.phase} <> 'captured' AND ${t.capturedBindingId} IS NULL)`,
    ),
    check(
      "provider_profile_auth_time_check",
      sql`${t.createdAt} >= 0 AND ${t.updatedAt} >= ${t.createdAt} AND ${t.deadlineAt} > ${t.createdAt}`,
    ),
  ],
);
