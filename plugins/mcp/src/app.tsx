import { useEffect, useState } from "react";
import {
  definePluginApp,
  useRpc,
  type StandardSchemaV1InferOutput,
} from "@get-bb/plugin-sdk/app";
import type { catalogRpcContract } from "./catalog.js";
import "./app.css";

type CatalogView = StandardSchemaV1InferOutput<
  (typeof catalogRpcContract)["catalog"]["output"]
>;

function Catalog() {
  const rpc = useRpc<typeof catalogRpcContract>();
  const [catalog, setCatalog] = useState<CatalogView | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void rpc.call("catalog", null).then(
      (result) => {
        if (active) setCatalog(result);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [rpc]);

  return (
    <main className="mcp-catalog">
      <header className="mcp-catalog-header">
        <h1 className="text-xl font-semibold">MCP</h1>
        <p className="text-sm">Серверы из реестра IDE</p>
      </header>
      {error ? (
        <p role="alert" className="mcp-catalog-message text-sm">
          Не удалось загрузить каталог MCP.
        </p>
      ) : null}
      {!error && catalog === null ? (
        <p role="status" className="mcp-catalog-message text-sm">
          Загрузка…
        </p>
      ) : null}
      {catalog?.state === "missing" ? (
        <p className="mcp-catalog-message text-sm">Реестр MCP ещё не создан.</p>
      ) : null}
      {catalog?.state === "invalid" ? (
        <p role="alert" className="mcp-catalog-message text-sm">
          Не удалось прочитать реестр MCP: некорректный формат.
        </p>
      ) : null}
      {catalog?.state === "ready" && catalog.servers.length === 0 ? (
        <p className="mcp-catalog-message text-sm">
          В реестре пока нет серверов.
        </p>
      ) : null}
      {catalog?.state === "ready" && catalog.servers.length > 0 ? (
        <ul className="mcp-catalog-list">
          {catalog.servers.map((server) => (
            <li key={server.name} className="mcp-catalog-item">
              <span className="mcp-catalog-name text-sm font-medium">
                {server.name}
              </span>
              <span className="mcp-catalog-details text-xs">
                {server.transport} ·{" "}
                {server.onDemand ? "По запросу" : "Автоподключение настроено"}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </main>
  );
}

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "catalog",
    title: "MCP",
    icon: "Plug",
    path: "mcp-catalog",
    component: Catalog,
  });
});
