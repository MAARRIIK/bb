import type { WebProviderId } from "@bb/domain";
import { useState } from "react";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import "@/views/workspace.css";
import { useHosts } from "@/hooks/queries/host-queries";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { WebProviderSetup } from "@/components/onboarding/WebProviderSetup";
type Props = { providerId?: WebProviderId; initialHostId?: string | null };
export function WebConnectionsSettings(props: Props) {
  const hosts = useHosts();
  const ru = useResolvedInterfaceLanguage() === "ru";
  if (!hosts.data)
    return hosts.isError ? (
      <button
        type="button"
        className="workspace-outline"
        onClick={() => void hosts.refetch()}
      >
        {ru ? "Повторить загрузку машин" : "Retry loading machines"}
      </button>
    ) : (
      <p role="status">{ru ? "Загрузка машин…" : "Loading machines…"}</p>
    );
  return <WebHostSelection {...props} hosts={hosts} ru={ru} />;
}
function WebHostSelection({
  providerId,
  initialHostId,
  hosts,
  ru,
}: Props & { hosts: ReturnType<typeof useHosts>; ru: boolean }) {
  const [id, setId] = useState(() => {
    const connected = hosts.data?.filter((host) => host.status === "connected");
    return (
      initialHostId ?? (connected?.length === 1 ? connected[0]?.id : "") ?? ""
    );
  });
  const host = hosts.data?.find((value) => value.id === id);
  const hostControl = (
    <div className="workspace-web-field">
      <span>{ru ? "Машина" : "Machine"}</span>
      <OptionPicker
        label={ru ? "Машина WEB-профилей" : "WEB profile host"}
        value={id}
        onChange={setId}
        className="workspace-form-select"
        contentClassName="workspace-form-menu"
        options={[
          { value: "", label: ru ? "Выберите машину" : "Choose host" },
          ...(hosts.data ?? []).map((value) => ({
            value: value.id,
            label: value.name,
            description:
              value.status === "connected"
                ? ru
                  ? "Подключена"
                  : "Connected"
                : ru
                  ? "Не подключена"
                  : "Disconnected",
          })),
        ]}
      />
    </div>
  );
  return (
    <div className="workspace-web-connections space-y-4">
      {providerId ? null : (
        <div>
          <h3 className="text-sm font-semibold">
            {ru ? "WEB-аккаунты" : "WEB accounts"}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {ru
              ? "Выберите машину, на которой будут храниться профили и открываться окна входа."
              : "Choose the machine that stores profiles and opens sign-in windows."}
          </p>
        </div>
      )}
      {providerId ? null : hostControl}
      <WebProviderSetup
        hostId={host?.id ?? null}
        hostConnected={host?.status === "connected"}
        providerId={providerId}
        hostControl={hostControl}
        hostLabel={host?.name}
      />
    </div>
  );
}
