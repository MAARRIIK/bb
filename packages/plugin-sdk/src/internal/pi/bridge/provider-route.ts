import type { AvailableModel } from "../../../provider-bridge.js";

export function routePiModel(
  route: string | null,
  model: string | undefined,
  required: boolean,
): string | undefined {
  if (route === null) return model;
  if (!model) {
    if (required)
      throw new Error(`Select a ${route} model before starting a thread.`);
    return undefined;
  }
  return `${route}/${model}`;
}

export function routePiCatalog(
  route: string | null,
  catalog: { models: AvailableModel[]; selectedOnlyModels: AvailableModel[] },
) {
  if (route === null) return catalog;
  const project = (models: AvailableModel[]) =>
    models
      .filter((model) => model.routeProviderId === route)
      .map((model) => ({
        ...model,
        id: model.id.slice(route.length + 1),
        model: model.model.slice(route.length + 1),
        description: model.description?.replace(/ via Pi$/, ""),
      }));
  const models = project(catalog.models);
  if (models.length > 0 && !models.some((model) => model.isDefault))
    models[0] = { ...models[0]!, isDefault: true };
  return { models, selectedOnlyModels: project(catalog.selectedOnlyModels) };
}
