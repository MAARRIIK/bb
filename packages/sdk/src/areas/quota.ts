import type {
  QuotaResetState,
  QuotaResetManual,
  QuotaResetTargets,
  QuotaResetPolicyInput,
} from "@bb/server-contract";
import type {
  QuotaResetTarget,
  QuotaResetRecord,
  QuotaAutoPolicy,
} from "@bb/domain";
import type {
  QuotaRead,
  QuotaInventory,
  QuotaLedger,
} from "@bb/server-contract";
import type { QuotaSnapshot } from "@bb/domain";
import type { CreateSdkAreaArgs } from "./common.js";
export interface ExperimentalQuotaArea {
  resetTargets(): Promise<QuotaResetTargets>;
  resetState(target: QuotaResetTarget): Promise<QuotaResetState>;
  resetManual(input: QuotaResetManual): Promise<QuotaResetRecord | null>;
  resetReconcile(input: {
    target: QuotaResetTarget;
    idempotencyKey: string;
  }): Promise<QuotaResetRecord | null>;
  resetPolicy(input: QuotaResetPolicyInput): Promise<QuotaAutoPolicy>;
  inventory(options?: {
    cachedObservations?: boolean;
    live?: boolean;
  }): Promise<QuotaInventory>;
  read(input: QuotaRead): Promise<QuotaSnapshot>;
  ledger(input: { accountRef: string; limit: number }): Promise<QuotaLedger>;
}
export function createQuotaArea({
  transport,
}: CreateSdkAreaArgs): ExperimentalQuotaArea {
  const api = () => transport.api.v1.quota;
  return {
    resetTargets: () =>
      transport.readJson(api().reset.targets.$post({ json: {} })),
    resetState: (target) =>
      transport.readJson(api().reset.state.$post({ json: { target } })),
    resetManual: (input) =>
      transport.readJson(api().reset.manual.$post({ json: input })),
    resetReconcile: (input) =>
      transport.readJson(api().reset.reconcile.$post({ json: input })),
    resetPolicy: (input) =>
      transport.readJson(api().reset.policy.$post({ json: input })),
    inventory: (options = {}) =>
      transport.readJson(api().inventory.$post({ json: options })),
    read: (input) => transport.readJson(api().read.$post({ json: input })),
    ledger: (input) => transport.readJson(api().ledger.$post({ json: input })),
  };
}
export type {
  QuotaRead,
  QuotaInventory,
  QuotaLedger,
} from "@bb/server-contract";
export type { QuotaTarget, QuotaSnapshot, QuotaWindow } from "@bb/domain";

export type {
  QuotaResetState,
  QuotaResetManual,
  QuotaResetTargets,
  QuotaResetPolicyInput,
} from "@bb/server-contract";
export type {
  QuotaResetTarget,
  QuotaAutoPolicy,
  QuotaResetRecord,
} from "@bb/domain";
