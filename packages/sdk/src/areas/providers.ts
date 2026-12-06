import type { ProviderAccountProfileSelector } from "@bb/domain";
import type {
  ProviderProfileSignInStartRequest,
  ProviderProfileSignInRunRequest,
  ProviderProfileSignInResponse,
  ProviderAccountBindingScope,
  ProviderAccountProfilesListResponse,
  ProviderAccountProfileCreateResponse,
  ProviderAccountProfileRevokeResponse,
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

export type ProviderCaptureAccountArgs = ProviderAccountBindingArgs &
  (
    | {
        accountProfile?: Extract<
          ProviderAccountProfileSelector,
          { kind: "current" }
        >;
        expectedHostId?: string;
      }
    | {
        accountProfile: Extract<
          ProviderAccountProfileSelector,
          { kind: "registered" }
        >;
        expectedHostId: string;
      }
  );

export interface ExperimentalProviderProfileSignInArea {
  start(
    args: ProviderProfileSignInStartRequest & { signal?: AbortSignal },
  ): Promise<ProviderProfileSignInResponse>;
  status(
    args: ProviderProfileSignInRunRequest & { signal?: AbortSignal },
  ): Promise<ProviderProfileSignInResponse>;
  cancel(
    args: ProviderProfileSignInRunRequest & { signal?: AbortSignal },
  ): Promise<ProviderProfileSignInResponse>;
  capture(
    args: ProviderProfileSignInRunRequest & { signal?: AbortSignal },
  ): Promise<ProviderAccountBindingCaptureResponse>;
}

export interface ExperimentalProviderAccountProfilesArea {
  signIn: ExperimentalProviderProfileSignInArea;
  list(
    args: ProviderAccountBindingArgs,
  ): Promise<ProviderAccountProfilesListResponse>;
  create(
    args: ProviderAccountBindingArgs,
  ): Promise<ProviderAccountProfileCreateResponse>;
  revoke(
    args: ProviderAccountBindingArgs & {
      profileId: string;
      expectedHostId: string;
    },
  ): Promise<ProviderAccountProfileRevokeResponse>;
}

export type ProviderListResult = SystemProviderInfo[];
export type ProviderModelsResult = SystemExecutionOptionsResponse;

export interface ProvidersArea {
  experimental_accountProfiles: ExperimentalProviderAccountProfilesArea;
  accountBindings(
    args: ProviderAccountBindingArgs,
  ): Promise<ProviderAccountBindingInfo[]>;
  captureCurrentAccount(
    args: ProviderCaptureAccountArgs,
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
    experimental_accountProfiles: {
      signIn: {
        start({
          environmentId,
          expectedHostId,
          profileId,
          clientRequestId,
          signal,
        }) {
          return transport.readJson(
            transport.api.v1.system.providers.codex["account-profiles"][
              "sign-in"
            ].start.$post(
              {
                json: {
                  environmentId,
                  expectedHostId,
                  profileId,
                  clientRequestId,
                },
              },
              ...signalRequestArgs(signal),
            ),
          );
        },
        status({ runId, signal }) {
          return transport.readJson(
            transport.api.v1.system.providers.codex["account-profiles"][
              "sign-in"
            ].status.$post({ json: { runId } }, ...signalRequestArgs(signal)),
          );
        },
        cancel({ runId, signal }) {
          return transport.readJson(
            transport.api.v1.system.providers.codex["account-profiles"][
              "sign-in"
            ].cancel.$post({ json: { runId } }, ...signalRequestArgs(signal)),
          );
        },
        capture({ runId, signal }) {
          return transport.readJson(
            transport.api.v1.system.providers.codex["account-profiles"][
              "sign-in"
            ].capture.$post({ json: { runId } }, ...signalRequestArgs(signal)),
          );
        },
      },
      list({ providerId, environmentId, signal }) {
        return transport.readJson(
          transport.api.v1.system.providers[":id"]["account-profiles"].$get(
            { param: { id: providerId }, query: { environmentId } },
            ...signalRequestArgs(signal),
          ),
        );
      },
      create({ providerId, environmentId, signal }) {
        return transport.readJson(
          transport.api.v1.system.providers[":id"]["account-profiles"].$post(
            { param: { id: providerId }, json: { environmentId } },
            ...signalRequestArgs(signal),
          ),
        );
      },
      revoke({ providerId, environmentId, profileId, expectedHostId, signal }) {
        return transport.readJson(
          transport.api.v1.system.providers[":id"][
            "account-profiles"
          ].revoke.$post(
            {
              param: { id: providerId },
              json: { environmentId, profileId, expectedHostId },
            },
            ...signalRequestArgs(signal),
          ),
        );
      },
    },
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
            json: {
              environmentId: input.environmentId,
              ...(input.accountProfile === undefined
                ? {}
                : { accountProfile: input.accountProfile }),
              ...(input.expectedHostId === undefined
                ? {}
                : { expectedHostId: input.expectedHostId }),
            },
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
