import { autoLabels, type AutoDecision } from "@bb/domain";
import { useInterfaceTranslation } from "@/lib/interface-language";
import { autoAction } from "./codex-auto-control";
const reasons = {
  simple: ["Простой запрос", "Simple request"],
  docs: ["Документация", "Documentation"],
  fix: ["Локальное исправление", "Local fix"],
  feature: ["Новая функция", "Feature"],
  backend: ["Серверная логика", "Backend"],
  frontend: ["Интерфейс", "Frontend"],
  design: ["Дизайн", "Design"],
  debug: ["Поиск причины ошибки", "Debugging"],
  architecture: ["Архитектура", "Architecture"],
  refactor: ["Рефакторинг", "Refactoring"],
  review: ["Проверка кода", "Code review"],
  system: ["Системная задача", "System task"],
};
export function AutoDecisionDetails({
  threadId,
  decision,
}: {
  threadId: string;
  decision: AutoDecision;
}) {
  const { language } = useInterfaceTranslation();
  const ru = language === "ru";
  const levels: Record<string, string> = {
    low: "Низкая",
    medium: "Средняя",
    high: "Высокая",
    xhigh: "Очень высокая",
  };
  return (
    <details className="mt-1 text-xs text-muted-foreground">
      <summary className="cursor-pointer hover:text-foreground">
        Auto →{" "}
        {decision.model
          .replace(/^gpt-/, "")
          .replace(
            /-(astra|sol|terra|luna)$/,
            (_, s: string) => " " + s[0]!.toUpperCase() + s.slice(1),
          )}{" "}
        ·{" "}
        {ru
          ? (levels[decision.reasoningLevel] ?? decision.reasoningLevel)
          : decision.reasoningLevel}
      </summary>
      <div className="mt-2">
        {reasons[decision.taskClass][ru ? 0 : 1]} ·{" "}
        {autoLabels[decision.strategy][ru ? 0 : 1]} · Standard
      </div>
      {decision.fallback && (
        <div>
          {ru
            ? "Основная модель или глубина была недоступна."
            : "Preferred model or reasoning was unavailable."}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {[true, false].map((once) => (
          <button
            type="button"
            className="rounded-full border border-border px-2 py-1 hover:bg-state-hover"
            key={String(once)}
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent(autoAction, {
                  detail: { threadId, decision, once },
                }),
              )
            }
          >
            {once
              ? ru
                ? "На один запрос"
                : "Use once"
              : ru
                ? "Закрепить в чате"
                : "Pin in chat"}
          </button>
        ))}
      </div>
    </details>
  );
}
