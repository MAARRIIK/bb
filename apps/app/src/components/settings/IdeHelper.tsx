import { useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import type { HelperProposal } from "@bb/sdk";
import { Button } from "@bb/shared-ui/button";
import { Input } from "@bb/shared-ui/input";
import { Textarea } from "@bb/shared-ui/textarea";
import { sdk } from "@/lib/sdk";
import { useOperationLifetime } from "@/lib/use-operation-lifetime";
import { getRootComposeRoutePath } from "@/lib/route-paths";
export function IdeHelper({ workspace = false }: { workspace?: boolean }) {
  const navigate = useNavigate();
  const isAlive = useOperationLifetime();
  const [question, setQuestion] = useState(""),
    [context, setContext] = useState(""),
    [proposal, setProposal] = useState<HelperProposal | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const epoch = useRef(0),
    working = useRef(false);

  const invalidate = () => {
    epoch.current++;
    setProposal(null);
    setBusy(false);
    working.current = false;
  };
  const prepare = async () => {
    if (working.current) return;
    working.current = true;
    const ticket = ++epoch.current;
    const current = () => isAlive() && ticket === epoch.current;
    setBusy(true);
    setError("");
    setProposal(null);
    try {
      const p = await sdk.experimental_ideTools.prepare({ question, context });
      if (current()) setProposal(p);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    }
    if (current()) {
      working.current = false;
      setBusy(false);
    }
  };
  const contextField = (
    <label className="block text-sm">
      Выбранный контекст
      <Textarea
        aria-label="Helper context"
        value={context}
        maxLength={8000}
        onChange={(e) => {
          invalidate();
          setContext(e.target.value);
        }}
      />
    </label>
  );
  const explanation = (
    <>
      <p className="text-sm text-muted-foreground">
        Готовит запрос только из вопроса и контекста, который вы вставили ниже.
        Подготовка не читает историю, файлы, память и секреты. Сам диалог
        получит штатные системные и проектные инструкции.
      </p>
      <p className="text-sm text-muted-foreground">
        Подготовка не вызывает модель. Перед отправкой выберите модель, аккаунт
        и права в поле отправки; расход относится к выбранному подключению.
        Предложенные изменения применяйте через обычные настройки после
        проверки.
      </p>
    </>
  );
  const QuestionField = workspace ? Textarea : Input;
  return (
    <section
      aria-label="IDE helper"
      data-workspace-helper-form={workspace || undefined}
      className="space-y-3"
    >
      <h2 className="text-base font-medium">Помощник IDE</h2>
      {workspace ? (
        <p className="workspace-helper-message">
          Помогу подготовить запрос по работе IDE и предложить изменения
          настроек. Вы выберете модель и аккаунт перед отправкой в диалоге.
        </p>
      ) : (
        explanation
      )}
      <label className="block text-sm">
        {workspace ? "Вопрос по программе" : "Вопрос"}
        <QuestionField
          aria-label="Helper question"
          placeholder={workspace ? "Как сменить аккаунт?" : undefined}
          value={question}
          maxLength={4000}
          onChange={(e) => {
            invalidate();
            setQuestion(e.target.value);
          }}
        />
      </label>
      {workspace ? (
        <details className="workspace-helper-context">
          <summary>Контекст и порядок работы</summary>
          {explanation}
          {contextField}
        </details>
      ) : (
        contextField
      )}
      {error && <p role="alert">{error}</p>}
      <Button
        className={workspace ? "workspace-primary" : undefined}
        disabled={!question.trim() || busy}
        onClick={() => void prepare()}
      >
        {busy ? "Подготовка…" : "Подготовить предложение"}
      </Button>
      {workspace ? (
        <p className="text-xs text-muted-foreground">
          Подготовка не вызывает модель. Предложение откроется черновиком перед
          отправкой.
        </p>
      ) : null}
      {proposal && (
        <div className="space-y-2 rounded border p-3">
          <h3 className="text-sm font-medium">Запрос перед отправкой</h3>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words text-sm">
            {proposal.draft}
          </pre>
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() =>
                void navigate(getRootComposeRoutePath(), {
                  state: { focusPrompt: true, initialPrompt: proposal.draft },
                })
              }
            >
              Открыть черновик в диалоге
            </Button>
            <Button variant="outline" onClick={() => setProposal(null)}>
              Отменить предложение
            </Button>
          </div>
          <p className="text-sm text-muted-foreground">
            Ничего не отправлено и не применено. Уже существующий черновик не
            перезаписывается.
          </p>
        </div>
      )}
    </section>
  );
}
