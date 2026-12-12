import { autoLabels, autoStrategies, type AutoStrategy } from "@bb/domain";
import { isNonImeKey } from "@bb/shared-ui/lib/ime-keyboard";
import { Icon } from "@bb/shared-ui/icon";

import type { CodexAutoControl } from "./codex-auto-control";
const descriptions = {
  economy: [
    "Для простых задач предпочитает лёгкие модели.",
    "Prefers lighter models for simple tasks.",
  ],
  balanced: [
    "Подбирает модель и глубину по сложности задачи.",
    "Matches model and reasoning to the task.",
  ],
  quality: [
    "Для сложных задач выбирает более глубокий анализ.",
    "Uses deeper reasoning for complex tasks.",
  ],
};
export function autoLabel(strategy: AutoStrategy, ru: boolean) {
  return autoLabels[strategy][ru ? 0 : 1];
}
type Props = { control: CodexAutoControl; ru: boolean };
export function AutoRow({
  control,
  ru,
  settings,
}: Props & { settings: () => void }) {
  return (
    <div
      className={
        "flex items-center rounded-md hover:bg-state-hover " +
        (control.strategy ? "bg-state-hover" : "")
      }
    >
      <button
        type="button"
        className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-2 text-sm"
        aria-pressed={!!control.strategy}
        onClick={() => control.choose(control.strategy ?? "balanced")}
      >
        <svg
          className="size-4 shrink-0"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          viewBox="0 0 24 24"
          aria-hidden
        >
          <path d="M10 3Q10 11 2 12Q10 13 10 21Q11 13 18 12Q11 11 10 3ZM19 2v6m-3-3h6" />
        </svg>
        Auto{" "}
        <span className="truncate text-xs text-muted-foreground">
          {ru ? "Основной агент" : "Main agent"}
        </span>
        {control.strategy && <span className="ml-auto">✓</span>}
      </button>
      <button
        type="button"
        className="rounded-md p-2 text-muted-foreground hover:text-foreground"
        aria-label={ru ? "Настройки Auto" : "Auto settings"}
        onClick={settings}
      >
        <Icon name="SlidersHorizontal" className="size-4" />
      </button>
    </div>
  );
}
export function AutoStrategyRow({
  control,
  ru,
  settings,
}: Props & { settings: () => void }) {
  return control.strategy ? (
    <div className="shrink-0 border-t border-border px-3 py-2">
      <div className="mb-1 text-xs text-muted-foreground">
        {ru ? "Основной агент · Auto" : "Main agent · Auto"}
      </div>
      <button
        type="button"
        onClick={settings}
        className="w-full rounded-xl border border-border p-2 text-left text-sm hover:bg-state-hover"
      >
        <span className="float-right">›</span>
        {autoLabel(control.strategy, ru)}
        <span className="block text-xs text-muted-foreground">
          {descriptions[control.strategy][ru ? 0 : 1]}
        </span>
      </button>
    </div>
  ) : null;
}
export function AutoSettings({
  control,
  ru,
  back,
}: Props & { back: () => void }) {
  const current = control.strategy ?? "balanced";
  return (
    <div
      className="min-h-0 overflow-y-auto p-2 text-sm"
      onKeyDown={(e) => {
        if (isNonImeKey(e, "Escape")) {
          e.preventDefault();
          e.stopPropagation();
          back();
        }
      }}
    >
      <button
        type="button"
        className="w-full rounded-md p-2 text-left font-semibold hover:bg-state-hover"
        onClick={back}
      >
        ← {ru ? "Настройки Auto" : "Auto settings"}
      </button>
      <div className="px-2 py-1 text-xs text-muted-foreground">
        {ru ? "Основной агент · стратегия для каждого запроса" : "Main agent · strategy for each request"}
      </div>
      {autoStrategies.map((s) => (
        <button
          type="button"
          key={s}
          onClick={() => control.choose(s)}
          aria-pressed={control.strategy === s}
          className="my-0.5 w-full rounded-lg p-2 text-left hover:bg-state-hover aria-pressed:bg-state-hover"
        >
          {control.strategy === s && <span className="float-right">✓</span>}
          {autoLabel(s, ru)}
          <span className="block text-xs text-muted-foreground">
            {descriptions[s][ru ? 0 : 1]}
          </span>
        </button>
      ))}
      <label className="mt-2 flex items-center justify-between gap-2 border-t border-border px-2 py-3 text-xs">
        {ru ? "Использовать в новых чатах проекта" : "Use in new project chats"}
        <input
          type="checkbox"
          role="switch"
          checked={control.project === current}
          onChange={(e) => {
            if (e.target.checked) control.choose(current);
            control.setProject(e.target.checked ? current : undefined);
          }}
        />
      </label>
      <a
        className="block rounded-md p-2 hover:bg-state-hover"
        href="/workspace/models?provider=codex"
      >
        {ru ? "Модели и аккаунты" : "Models and accounts"} ↗
      </a>
      {control.strategy && (
        <button
          type="button"
          className="w-full rounded-md p-2 text-left hover:bg-state-hover"
          onClick={() => {
            control.choose();
            back();
          }}
        >
          {ru ? "Вернуть ручной выбор" : "Restore manual selection"}
        </button>
      )}
    </div>
  );
}
