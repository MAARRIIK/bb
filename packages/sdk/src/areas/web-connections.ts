import type { WebProfile } from "@bb/domain";
export type { WebProfile, WebProviderId } from "@bb/domain";
export type { WebProfileCreate, WebProfileAction } from "@bb/server-contract";
import type { WebProfileCreate, WebProfileAction,WebCatalogResponse } from "@bb/server-contract";
import type { CreateSdkAreaArgs } from "./common.js";
export interface ExperimentalWebConnectionsArea {
  catalog():Promise<WebCatalogResponse>;
  list(input:{hostId:string}):Promise<{profiles:WebProfile[]}>;
  create(input:WebProfileCreate):Promise<WebProfile>;
  action(input:WebProfileAction):Promise<WebProfile>;
}
export function createWebConnectionsArea({ transport }: CreateSdkAreaArgs):ExperimentalWebConnectionsArea {
  const api = () => transport.api.v1["web-connections"];
  return {
    catalog: () => transport.readJson(api().catalog.$get()),
    list: (input: { hostId: string }) =>
      transport.readJson(api().list.$post({ json: input })),
    create: (input: WebProfileCreate): Promise<WebProfile> =>
      transport.readJson(api().create.$post({ json: input })),
    action: (input: WebProfileAction): Promise<WebProfile> =>
      transport.readJson(api().action.$post({ json: input })),
  };
}
