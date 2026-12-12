import {
  autoStrategies,
  autoPolicyVersion,
  type AutoStrategy,
  type PromptInput,
  type AutoDecision,
  type AvailableModel,
} from "@bb/domain";
const ids = {
  Luna: "gpt-6-luna",
  Terra: "gpt-6.1-terra",
  "Sol 6.2": "gpt-6.2-sol",
  "Sol 6.1": "gpt-6.1-sol",
  Astra: "gpt-6.3-astra",
};
function pair(
  name: keyof typeof ids,
  reasoningLevel: "low" | "medium" | "high" | "xhigh",
) {
  return { model: ids[name], reasoningLevel, serviceTier: "default" as const };
}
const matrix = {
  simple: [pair("Luna", "low"), pair("Luna", "low"), pair("Luna", "medium")],
  docs: [pair("Luna", "low"), pair("Luna", "medium"), pair("Terra", "medium")],
  fix: [
    pair("Luna", "medium"),
    pair("Terra", "medium"),
    pair("Sol 6.2", "medium"),
  ],
  feature: [
    pair("Terra", "medium"),
    pair("Sol 6.2", "medium"),
    pair("Astra", "medium"),
  ],
  backend: [
    pair("Terra", "medium"),
    pair("Sol 6.2", "medium"),
    pair("Astra", "medium"),
  ],
  frontend: [
    pair("Terra", "medium"),
    pair("Sol 6.2", "medium"),
    pair("Astra", "medium"),
  ],
  design: [
    pair("Sol 6.2", "medium"),
    pair("Astra", "low"),
    pair("Astra", "medium"),
  ],
  debug: [
    pair("Sol 6.1", "high"),
    pair("Astra", "medium"),
    pair("Astra", "high"),
  ],
  architecture: [
    pair("Sol 6.1", "high"),
    pair("Astra", "medium"),
    pair("Astra", "high"),
  ],
  refactor: [
    pair("Sol 6.2", "medium"),
    pair("Sol 6.2", "high"),
    pair("Astra", "medium"),
  ],
  review: [
    pair("Sol 6.1", "high"),
    pair("Astra", "medium"),
    pair("Astra", "high"),
  ],
  system: [
    pair("Sol 6.2", "high"),
    pair("Astra", "high"),
    pair("Astra", "xhigh"),
  ],
} as const;
export function autoInput(input: readonly PromptInput[]) {
  const visible = input.filter((x) => x.visibility !== "agent-only");
  return {
    text: visible
      .flatMap((x) => (x.type === "text" ? [x.text] : []))
      .join("\n"),
    image: visible.some((x) => x.type === "image" || x.type === "localImage"),
  };
}
export function continuesAuto(text: string) {
  return /^(?:(?:да|ок|хорошо|пожалуйста)[,\s]+)?(?:продолж(?:ай|и)(?: работу| с того же места)?|дальше|следующий шаг|заверши начатое|continue|go on|keep going|next step)[.!…\s]*$/iu.test(
    text.trim(),
  );
}
export function classifyAuto(text: string, image = false): keyof typeof matrix {
  const s = text
    .toLowerCase()
    .replace(
      /\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)|^\s*>.*$|\x60[^\x60]*\x60|«[^»]*»|"[^"]*"/gm,
      " ",
    );
  if (
    /очеред|queue|брокер|broker|реплик|replica/.test(s) &&
    /сервер|server|клиент|client|worker|воркер|сервис|service|баз[аеуы]|storage/.test(
      s,
    ) &&
    /потер|теря|пропад|дубл|гонк|рассинх|lost|loss|race|duplicat/.test(s)
  )
    return "system";
  const areas = [
    /бэкенд|сервер|backend|server|\bapi\b/,
    /фронтенд|frontend|интерфейс|\bui\b/,
    /миграци|хранилищ|баз[аеуы] данных|database|schema/,
  ].filter((pattern) => pattern.test(s)).length;
  if (
    areas >= 2 &&
    /совместим|транзакц|откат|синхрон|атомар|rollback|transaction|consistency/.test(
      s,
    )
  )
    return "system";
  if (/архитектур|спроектиру|architect/.test(s)) return "architecture";
  if (/ревью|аудит|review|audit|проверь изменения|найди регрессии/.test(s))
    return "review";
  if (/рефактор|refactor/.test(s)) return "refactor";
  if (
    /падает|зависает|не работает|flaky|crash|race condition|причин|разберись|почему|диагност|debug|root cause|intermittent|периодич|иногда/.test(
      s,
    )
  )
    return "debug";
  if (/по макет|по скрин|пиксель|по дизайну|1:1|figma|mockup/.test(s))
    return "design";
  if (
    image &&
    /как на|повтори|сверь|сравни|дизайн|вёрстк|верстк|match|recreate|layout/.test(
      s,
    )
  )
    return "design";
  if (areas > 1) return "feature";
  if (
    /(?:добавь|реализуй|создай|implement|add) .*(?:экран|форму|компонент|панель|страниц|component|screen)/.test(
      s,
    )
  )
    return "frontend";
  if (/опечат|переимен|цвет|отступ|typo|rename|color/.test(s)) return "simple";
  if (/документ|readme|documentation|инструкци[юя]/.test(s)) return "docs";
  if (/исправ|почин|поправ|fix\b/.test(s)) return "fix";
  if (/бэкенд|сервер|backend|endpoint|\bapi\b|миграци/.test(s))
    return "backend";
  if (/фронтенд|интерфейс|компонент|frontend|верстк|вёрстк|экран|кнопк/.test(s))
    return "frontend";
  return "feature";
}
export function delegatedClass(text: string, image: boolean, title: string) {
  const primary = classifyAuto(text, image);
  if (primary !== "feature") return primary;
  const role = title.trim().toLowerCase();
  if (/ревью|review|аудит|проверка изменений/.test(role)) return "review";
  if (/архитектор|architect/.test(role)) return "architecture";
  if (/диагност|debug|поиск причины/.test(role)) return "debug";
  if (/дизайн|designer/.test(role)) return "design";
  if (/writer|документ/.test(role)) return "docs";
  if (
    !image &&
    /^(?:запусти|прогони|выполни|run) (?:только |only )?(?:тесты|линтер|typecheck|tests|lint)[.!\s]*$/iu.test(
      text.trim(),
    )
  )
    return "simple";
  return primary;
}
export function summarizeAuto(
  strategy: AutoStrategy,
  input: import("@bb/domain").PromptInput[],
  execution: { model: string; reasoningLevel: string },
  resolvedClass?: AutoDecision["taskClass"],
): import("@bb/domain").AutoDecision {
  const { text, image } = autoInput(input);
  const taskClass = resolvedClass ?? classifyAuto(text, image);
  const expected = matrix[taskClass][autoStrategies.indexOf(strategy)]!;
  return {
    strategy,
    taskClass,
    policyVersion: autoPolicyVersion,
    model: execution.model,
    reasoningLevel: execution.reasoningLevel,
    fallback:
      expected.model !== execution.model ||
      expected.reasoningLevel !== execution.reasoningLevel,
  };
}
export function decideAuto(
  strategy: AutoStrategy,
  text: string,
  models: readonly Pick<
    AvailableModel,
    | "model"
    | "supportedReasoningEfforts"
    | "reasoningDiscovery"
    | "routeProviderId"
  >[],
  hidden: ReadonlySet<string>,
  previous?: AutoDecision,
  image = false,
  delegatedTitle?: string,
) {
  const taskClass =
    previous?.taskClass ??
    (delegatedTitle
      ? delegatedClass(text, image, delegatedTitle)
      : classifyAuto(text, image));
  const candidates = matrix[taskClass]
    .slice(0, autoStrategies.indexOf(strategy) + 1)
    .reverse();
  const choices: ReturnType<typeof pair>[] = [...candidates];
  if (taskClass === "simple" || taskClass === "docs")
    choices.push(pair("Terra", "medium"));
  if (
    ["feature", "frontend", "backend", "design", "refactor", "fix"].includes(
      taskClass,
    )
  )
    for (const p of candidates)
      if (p.model === ids["Sol 6.2"])
        choices.push(pair("Sol 6.1", p.reasoningLevel));
  const preferred = choices[0]!;
  if (previous?.strategy === strategy) {
    const index = choices.findIndex(
      (p) =>
        p.model === previous.model &&
        p.reasoningLevel === previous.reasoningLevel,
    );
    if (index < 0) return null;
    choices.splice(0, index);
  }
  for (const p of choices) {
    if (hidden.has(p.model)) continue;
    if (
      models.some(
        (m) =>
          m.model === p.model &&
          (!m.routeProviderId || m.routeProviderId === "codex") &&
          m.reasoningDiscovery === "known" &&
          m.supportedReasoningEfforts.some(
            (e) => e.reasoningEffort === p.reasoningLevel,
          ),
      )
    )
      return {
        ...p,
        strategy,
        taskClass,
        policyVersion: autoPolicyVersion as typeof autoPolicyVersion,
        fallback:
          preferred.model !== p.model ||
          preferred.reasoningLevel !== p.reasoningLevel,
      };
  }
  return null;
}
