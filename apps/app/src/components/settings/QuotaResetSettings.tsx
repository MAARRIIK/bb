import { useEffect, useRef, useState } from "react";
import type { QuotaResetTarget } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { sdk } from "@/lib/sdk";
import { useQuotaResetControls } from "@/hooks/queries/quota-reset-queries";
function intentKey(target: QuotaResetTarget) {
  return "bb.quota.reset.intent:" + JSON.stringify(target);
}
function timestamp(value: number | null) {
  if (value === null || !Number.isFinite(new Date(value).getTime()))
    return "неизвестно";
  return new Date(value).toLocaleString("ru-RU");
}
export function QuotaResetSettings() {
  const { targets, selected, target, state, busy, error, select, run } =
    useQuotaResetControls();
  const [confirmedScope, setConfirmedScope] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now);
  const scope = target ? intentKey(target) : "";
  const confirmationScope = JSON.stringify([
    scope,
    state?.observation?.observedAt,
    state?.operation?.operationId,
  ]);
  const confirmed = confirmedScope === confirmationScope;
  const currentScope = useRef(scope);
  useEffect(() => {
    const cancellation = new AbortController();
    currentScope.current = scope;
    queueMicrotask(() => {
      if (!cancellation.signal.aborted) setNow(Date.now());
    });
    return () => {
      cancellation.abort();
      currentScope.current = "";
    };
  }, [scope, state?.observation?.observedAt, state?.operation?.operationId]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);
  const observation = state?.observation ?? null;
  const fresh =
    observation !== null &&
    observation.observedAt <= now &&
    now - observation.observedAt < 60_000;
  const credit = observation?.credits?.some(
    (c) =>
      c.coverage === "codexRateLimits" &&
      c.status === "available" &&
      c.grantedAt !== null &&
      c.grantedAt <= now / 1000 &&
      (c.expiry.kind === "none" ||
        (c.expiry.kind === "at" && c.expiry.unixSeconds > now / 1000)),
  );
  const exhausted = observation?.windows.some(
    (w) =>
      w.usedPercent !== null &&
      w.usedPercent >= 100 &&
      w.durationMins !== null &&
      w.durationMins > 0 &&
      (w.resetsAt === null || w.resetsAt > now / 1000),
  );
  const canReset =
    state?.canReset === true &&
    fresh &&
    credit &&
    exhausted &&
    state.availableCount !== null &&
    state.availableCount > 0;
  const reason =
    state?.reason ??
    (observation && !fresh
      ? "Данные устарели или часы источника расходятся. Обновите состояние."
      : state?.canReset && !canReset
        ? "Подтверждение окна или доступного кредита устарело. Обновите состояние."
        : null);
  const manual = async (value: QuotaResetTarget) => {
    const key = intentKey(value);
    let id: string | null;
    try {
      id = sessionStorage.getItem(key);
      if (!id) {
        id = crypto.randomUUID();
        sessionStorage.setItem(key, id);
      }
    } catch {
      throw new Error(
        "Не удалось сохранить ключ операции. Сброс не отправлен.",
      );
    }
    const result = await sdk.experimental_quota.resetManual({
      target: value,
      clientRequestId: id,
      confirmed: true,
    });
    if (result?.state === "confirmed") sessionStorage.removeItem(key);
    if (currentScope.current === key) setConfirmedScope(null);
  };
  return (
    <section
      className="space-y-3 rounded-lg border border-border bg-card p-4"
      aria-label="Лимиты и сброс Codex"
    >
      <h3 className="text-sm font-medium">Лимиты и сброс Codex</h3>
      <p className="text-xs text-muted-foreground">
        Выберите открытый native-сеанс проверенного аккаунта. Обновление только
        читает квоту; сброс может израсходовать один кредит.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="block w-full min-w-0 text-xs">
          Сеанс аккаунта
          <select
            className="mt-1 block w-full min-w-0 rounded border border-border bg-background p-2"
            value={selected ?? ""}
            disabled={busy}
            onChange={(event) => select(event.target.value)}
          >
            <option value="">Выберите сеанс</option>
            {targets.data?.targets.map((t) => (
              <option key={t.threadId} value={t.threadId}>
                {t.title} · {t.accountLabel}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="outline"
          disabled={targets.isFetching}
          onClick={() => void targets.refetch()}
        >
          Обновить список сеансов
        </Button>
        <Button
          disabled={!target || busy}
          onClick={() => void run(async () => {})}
        >
          {busy ? "Проверка…" : "Обновить состояние"}
        </Button>
      </div>
      {targets.isError ? (
        <p role="alert" className="text-xs text-destructive">
          Не удалось загрузить сеансы. Повторите обновление списка.
        </p>
      ) : null}
      {targets.data?.targets.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Нет открытых привязанных сеансов Codex.
        </p>
      ) : null}
      {state ? (
        <>
          <p className="text-xs">
            Доступно кредитов: {state.availableCount ?? "—"}
          </p>
          {observation ? (
            <div className="space-y-2" aria-label="Окна выбранного аккаунта">
              <p className="text-xs text-muted-foreground">
                Измерено: {timestamp(observation.observedAt)} ·{" "}
                {fresh ? "Свежие данные" : "Устаревшие данные"}
              </p>
              {observation.windows.map((w, index) => (
                <div
                  key={index}
                  className="rounded border border-border p-2 text-xs"
                >
                  <p>
                    {w.durationMins === 300
                      ? "5 часов"
                      : w.durationMins === 10080
                        ? "7 дней"
                        : w.durationMins === null
                          ? "Окно неизвестно"
                          : w.durationMins + " мин"}{" "}
                    · Осталось:{" "}
                    {w.usedPercent === null
                      ? "—"
                      : Math.max(0, 100 - w.usedPercent).toLocaleString(
                          "ru-RU",
                        ) + "%"}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    Восстановление:{" "}
                    {timestamp(w.resetsAt === null ? null : w.resetsAt * 1000)}
                    {w.resetsAt !== null && w.resetsAt * 1000 <= now
                      ? " · время наступило, нужна проверка"
                      : ""}
                  </p>
                </div>
              ))}
              {observation.credits?.map((c, i) => (
                <p key={i} className="text-xs text-muted-foreground">
                  Кредит {i + 1}:{" "}
                  {c.status === "available"
                    ? "доступен"
                    : c.status === "redeemed"
                      ? "использован"
                      : c.status === "redeeming"
                        ? "применяется"
                        : "статус неизвестен"}{" "}
                  ·{" "}
                  {c.coverage === "codexRateLimits"
                    ? "лимиты Codex"
                    : "область неизвестна"}{" "}
                  ·{" "}
                  {c.expiry.kind === "none"
                    ? "без срока"
                    : c.expiry.kind === "unknown"
                      ? "срок неизвестен"
                      : "до " + timestamp(c.expiry.unixSeconds * 1000)}
                </p>
              ))}
            </div>
          ) : null}
          {reason ? (
            <p role="status" className="text-xs text-muted-foreground">
              {reason}
            </p>
          ) : null}
          {state.operation ? (
            <p className="break-all text-xs">
              Операция {state.operation.operationId}:{" "}
              {state.operation.state === "confirmed"
                ? "подтверждена"
                : state.operation.state === "uncertain"
                  ? "исход неизвестен"
                  : "принята"}
            </p>
          ) : null}
          <label className="block text-xs">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy || !canReset}
              onChange={(e) =>
                setConfirmedScope(e.target.checked ? confirmationScope : null)
              }
            />{" "}
            Подтверждаю расходование одного подходящего кредита для этого
            аккаунта
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy || !canReset || !confirmed}
              onClick={() => void run(manual)}
            >
              Запросить сброс / повторить
            </Button>
            {state.operation && state.operation.state !== "confirmed" ? (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void run((value) =>
                    sdk.experimental_quota.resetReconcile({
                      target: value,
                      idempotencyKey:
                        state.operation!.proof.intent.idempotencyKey,
                    }),
                  )
                }
              >
                Сверить исход прежней операции
              </Button>
            ) : null}
          </div>
          <label className="block text-xs">
            <input
              type="checkbox"
              checked={state.policy?.enabled ?? false}
              disabled={busy || (!state.supported && !state.policy?.enabled)}
              onChange={(event) => {
                const enabled = event.target.checked;
                void run((value) =>
                  sdk.experimental_quota.resetPolicy({
                    target: value,
                    enabled,
                    expectedRevision: state.policy?.revision ?? 0,
                  }),
                );
              }}
            />{" "}
            Автосброс только для этого аккаунта, когда свежая квота исчерпана
          </label>
          <p className="text-xs text-muted-foreground">
            По умолчанию выключен. Выключение отменяет ещё не начатый сброс.
            Неизвестный исход начатой операции требует сверки; новый кредит
            автоматически не выбирается.
          </p>
          {!state.supported && state.policy?.enabled ? (
            <p className="text-xs text-muted-foreground">
              Разрешение сохранено, но запуск недоступен. Его можно выключить.
            </p>
          ) : null}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
