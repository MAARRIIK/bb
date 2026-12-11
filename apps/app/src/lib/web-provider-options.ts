import { webProviderCatalog } from "@bb/domain";
export const WEB_PROVIDER_OPTIONS = webProviderCatalog.map(provider=>({id:provider.id,label:provider.label,url:provider.loginUrl,route:provider.route,reason:provider.reason}));
export function isWebProvider(id: string) {
  return WEB_PROVIDER_OPTIONS.some((provider) => provider.id === id);
}
