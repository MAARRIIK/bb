import { useState } from "react";
import { experimental_piExtensionUiPayloadDataSchema as payloadSchema } from "@get-bb/plugin-sdk/provider-bridge/pi-ui";
import type { PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function OpenRouterDialog({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const raw = interaction.payload;
  const data =
    typeof raw === "object" && raw !== null && "data" in raw ? raw.data : raw;
  const parsed = payloadSchema.safeParse(data);
  const request = parsed.success ? parsed.data : null;
  const [value, setValue] = useState(request?.prefill ?? "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function answer(value: string | boolean) {
    setBusy(true);
    setFailed(false);
    try {
      await submit(value);
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(event) => {
        event.preventDefault();
        void answer(value);
      }}
    >
      {request ? (
        <>
          <p>{request.fullTitle ?? request.message}</p>
          {request.method === "select" ? (
            <select
              aria-label={request.fullTitle ?? "Choice"}
              disabled={busy}
              value={value}
              onChange={(event) => setValue(event.target.value)}
            >
              <option value="">…</option>
              {request.options?.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          ) : null}
          {request.method === "input" ? (
            <Input
              aria-label={request.fullTitle ?? "Answer"}
              value={value}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : null}
          {request.method === "editor" ? (
            <textarea
              aria-label={request.fullTitle ?? "Answer"}
              value={value}
              disabled={busy}
              onChange={(event) => setValue(event.target.value)}
            />
          ) : null}
          {request.method === "confirm" ? (
            <>
              <Button
                type="button"
                disabled={busy}
                onClick={() => void answer(true)}
              >
                Yes
              </Button>
              <Button
                type="button"
                disabled={busy}
                onClick={() => void answer(false)}
              >
                No
              </Button>
            </>
          ) : (
            <Button
              type="submit"
              disabled={
                busy ||
                (request.method === "select" &&
                  !request.options?.includes(value))
              }
            >
              Submit
            </Button>
          )}
        </>
      ) : (
        <p>This request could not be displayed.</p>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() => void cancel()}
      >
        Cancel
      </Button>
      {failed ? (
        <p role="alert">Could not submit the answer. Try again.</p>
      ) : null}
    </form>
  );
}
