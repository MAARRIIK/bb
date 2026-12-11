import type {
  HelperPrepare,
  HelperProposal,
  IdeSearch,
  IdeSearchResult,
  DiagnosticExport,
} from "@bb/server-contract";
import type {
  PortableSnapshot,
  PortableApply,
  PortableReset,
} from "@bb/server-contract";
import type { CreateSdkAreaArgs } from "./common.js";
export interface ExperimentalIdeToolsArea {
  preferencesExport():Promise<PortableSnapshot>;
  preferencesApply(input:PortableApply):Promise<PortableSnapshot>;
  preferencesReset(input:PortableReset):Promise<PortableSnapshot>;
  prepare(input:HelperPrepare):Promise<HelperProposal>;
  search(input:IdeSearch,options?:{signal?:AbortSignal}):Promise<IdeSearchResult>;
  diagnostics(input:{threadId:string}):Promise<DiagnosticExport>;
}
export function createIdeToolsArea({ transport }: CreateSdkAreaArgs):ExperimentalIdeToolsArea {
  const api = () => transport.api.v1["ide-tools"];
  return {
    preferencesExport: (): Promise<PortableSnapshot> =>
      transport.readJson(api().preferences.export.$post({ json: {} })),
    preferencesApply: (input: PortableApply): Promise<PortableSnapshot> =>
      transport.readJson(api().preferences.apply.$post({ json: input })),
    preferencesReset: (input: PortableReset): Promise<PortableSnapshot> =>
      transport.readJson(api().preferences.reset.$post({ json: input })),
    prepare: (input: HelperPrepare): Promise<HelperProposal> =>
      transport.readJson(api().prepare.$post({ json: input })),
    search: (
      input: IdeSearch,
      options?: { signal?: AbortSignal },
    ): Promise<IdeSearchResult> =>
      transport.readJson(
        api().search.$post(
          { json: input },
          { init: { signal: options?.signal } },
        ),
      ),
    diagnostics: (input: { threadId: string }): Promise<DiagnosticExport> =>
      transport.readJson(api().diagnostics.$post({ json: input })),
  };
}
export type {
  HelperPrepare,
  HelperProposal,
  IdeSearch,
  IdeSearchResult,
  DiagnosticExport,
} from "@bb/server-contract";
export type {
  PortableSnapshot,
  PortablePreferences,
  PortableApply,
  PortableReset,
} from "@bb/server-contract";
