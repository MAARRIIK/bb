import { Navigate, useParams } from "react-router-dom";
import { PERSONAL_PROJECT_ID } from "@bb/domain";
import { Button } from "@bb/shared-ui/button";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import { WorkspaceModels } from "./WorkspaceModels";
import { WorkspaceTeams } from "./WorkspaceTeams";
import "./workspace.css";
import { WorkspaceUsage } from "./WorkspaceUsage";
import { WorkspaceDiagnostics } from "./WorkspaceDiagnostics";
import { PageShell } from "@/components/ui/page-shell";

function TeamsPage({ ru }: { ru: boolean }) {
  const projects = useSidebarNavigation();
  if (projects.isPending)
    return (
      <p role="status">{ru ? "Загрузка проектов…" : "Loading projects…"}</p>
    );
  if (projects.isError)
    return (
      <div role="alert">
        <p>
          {ru ? "Не удалось загрузить проекты." : "Could not load projects."}
        </p>
        <Button onClick={() => void projects.refetch()}>
          {ru ? "Повторить" : "Retry"}
        </Button>
      </div>
    );
  return (
    <WorkspaceTeams
      projects={projects.data.projects.filter(
        (project) => project.id !== PERSONAL_PROJECT_ID,
      )}
      ru={ru}
    />
  );
}

export function WorkspaceView() {
  const { page } = useParams();
  const ru = useResolvedInterfaceLanguage() === "ru";
  if (page === "browser") return <Navigate to="/?panel=browser" replace />;
  if (
    page !== "teams" &&
    page !== "models" &&
    page !== "usage" &&
    page !== "diagnostics"
  )
    return <Navigate to="/" replace />;
  return (
    <PageShell
      scrollBehavior="static"
      maxWidthClassName="max-w-none"
      contentClassName="workspace-page-body"
    >
      <div data-workspace-page={page} className="w-full space-y-6">
        {page === "teams" ? (
          <TeamsPage ru={ru} />
        ) : page === "models" ? (
          <WorkspaceModels ru={ru} />
        ) : page === "usage" ? (
          <WorkspaceUsage ru={ru} />
        ) : (
          <WorkspaceDiagnostics ru={ru} />
        )}
      </div>
    </PageShell>
  );
}
