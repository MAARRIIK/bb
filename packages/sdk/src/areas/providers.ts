import type {
  ProviderAccountBindingScope,
  ProviderAccountBindingInfo,
  ProviderAccountBindingCaptureResponse,
  SystemExecutionOptionsResponse,
  SystemProviderInfo,
  SystemProviderCatalogEntry,
  SystemProvidersQuery,
} from "@bb/server-contract";
import {
  readExecutionOptions,
  signalRequestArgs,
  type CreateSdkAreaArgs,
} from "./common.js";

export type ProviderHostRoutingArgs =
  | { environmentId: string; hostId?: never }
  | { environmentId?: never; hostId: string }
  | { environmentId?: never; hostId?: never };

export type ProviderListArgs = ProviderHostRoutingArgs & {
  capability?: SystemProvidersQuery["capability"];
  signal?: AbortSignal;
};
type UnboundProviderModelsArgs = (
  | { environmentId: string; hostId?: never; projectId?: never }
  | { environmentId?: never; hostId: string; projectId?: string }
  | { environmentId?: never; hostId?: never; projectId?: string }
) & {
  providerId?: string;
  accountBindingId?: never;
};

export type ProviderModelsArgs = (
  | UnboundProviderModelsArgs
  | {
      environmentId: string;
      providerId: string;
      accountBindingId: string;
      hostId?: never;
      projectId?: never;
    }
) & {
  preferCached?: boolean;
  selectedModel?: string;
  signal?: AbortSignal;
};

export type ProviderAccountBindingArgs = ProviderAccountBindingScope & {
  providerId: string;
  signal?: AbortSignal;
};

export type ProviderListResult = SystemProviderInfo[];
export type ProviderModelsResult = SystemExecutionOptionsResponse;

export interface ProvidersArea {
  accountBindings(
    args: ProviderAccountBindingArgs,
  ): Promise<ProviderAccountBindingInfo[]>;
  captureCurrentAccount(
    args: ProviderAccountBindingArgs,
  ): Promise<ProviderAccountBindingCaptureResponse>;
  catalog(): Promise<SystemProviderCatalogEntry[]>;
  setEnabled(args: {
    providerId: string;
    enabled: boolean;
  }): Promise<SystemProviderCatalogEntry[]>;
  list(args?: ProviderListArgs): Promise<ProviderListResult>;
  models(args?: ProviderModelsArgs): Promise<ProviderModelsResult>;
}

export function createProvidersArea(args: CreateSdkAreaArgs): ProvidersArea {
  const { transport } = args;
  return {
    async accountBindings(input) {
      return transport.readJson(
        transport.api.v1.system.providers[":id"]["account-bindings"].$get(
          {
            param: { id: input.providerId },
            query: { environmentId: input.environmentId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async captureCurrentAccount(input) {
      return transport.readJson(
        transport.api.v1.system.providers[":id"][
          "account-bindings"
        ].capture.$post(
          {
            param: { id: input.providerId },
            json: { environmentId: input.environmentId },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async catalog() {
      return transport.readJson(
        transport.api.v1.system.providers.catalog.$get(),
      );
    },
    async setEnabled(input) {
      return transport.readJson(
        transport.api.v1.system.providers[":id"].enabled.$put({
          param: { id: input.providerId },
          json: { enabled: input.enabled },
        }),
      );
    },
    async list(input = {}) {
      return transport.readJson(
        transport.api.v1.system.providers.$get(
          {
            query: {
              capability: input.capability,
              environmentId: input.environmentId,
              hostId: input.hostId,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async models(input = {}) {
      return readExecutionOptions(transport, input);
    },
  };
}
