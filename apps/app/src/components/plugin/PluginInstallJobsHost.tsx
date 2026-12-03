import { useCustomInstructionsReview } from "./use-custom-instructions-review";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getRootComposeRoutePath } from "@/lib/route-paths";
import { FreeLlmApiInstallOffer } from "./FreeLlmApiInstallOffer";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  PluginInstallJob,
  PluginInstallJobState,
} from "@bb/server-contract";
import { appToast } from "@/components/ui/app-toast";
import { usePluginNotificationAction } from "@/components/plugin/PluginNotificationDescription";
import {
  applyInstalledPlugin,
  invalidatePluginCatalogSearch,
  invalidatePluginList,
} from "@/hooks/cache-owners/plugin-cache-owner";
import {
  isActivePluginInstallJob,
  useCancelPluginInstallJob,
  usePluginInstallJobs,
  type ActivePluginInstallJob,
} from "@/hooks/queries/plugin-install-job-queries";

function toastId(job: PluginInstallJob): string {
  return `plugin-install:${job.id}`;
}

function progressTitle(job: ActivePluginInstallJob): string {
  switch (job.state) {
    case "queued":
      return "Plugin installation queued";
    case "running":
      return "Installing plugin…";
    case "cancelling":
      return "Cancelling installation…";
  }
}

export function reportPluginInstallJobs({
  jobs,
  seenStates,
  queryClient,
  cancelJob,
  action,
  onInstalled,
}: {
  jobs: readonly PluginInstallJob[];
  seenStates: Map<string, PluginInstallJobState>;
  queryClient: QueryClient;
  cancelJob: (jobId: string) => void;
  action: ReturnType<typeof usePluginNotificationAction>;
  onInstalled?: () => void;
}): void {
  for (const job of jobs) {
    const previous = seenStates.get(job.id);
    seenStates.set(job.id, job.state);
    if (previous === job.state) continue;
    const id = toastId(job);
    if (isActivePluginInstallJob(job)) {
      appToast.loading(progressTitle(job), {
        id,
        description: job.displayName,
        ...(job.state === "cancelling"
          ? {}
          : {
              action: {
                label: "Cancel",
                onClick: (event) => {
                  event.preventDefault();
                  cancelJob(job.id);
                },
              },
            }),
      });
      continue;
    }
    if (previous === undefined) continue;
    if (job.state === "succeeded") {
      applyInstalledPlugin({ queryClient, plugin: job.plugin });
      void invalidatePluginList({ queryClient });
      invalidatePluginCatalogSearch({ queryClient });
      onInstalled?.();
      const name = job.plugin.name ?? job.plugin.id;
      if (job.plugin.sourceNotice === null) {
        appToast.success("Plugin installed", {
          id,
          description: name,
          action: action(job.plugin.id, "app"),
        });
      } else {
        appToast.warning(`${name} installed`, {
          id,
          description: job.plugin.sourceNotice,
          action: action(job.plugin.id, "app"),
        });
      }
    } else if (job.state === "failed") {
      appToast.error("Plugin installation failed", {
        id,
        description: `${job.displayName} — ${job.error}`,
        ...(job.target.kind === "catalog"
          ? { action: action(job.target.entryId, "catalog") }
          : {}),
      });
    } else {
      appToast.message("Plugin install cancelled", {
        id,
        description: job.displayName,
      });
    }
  }
}

const FREE_LLM_API_OFFER_DISMISSED = "bb.freellmapi.install-offer.dismissed";

function offerDismissed(): boolean {
  try {
    return window.localStorage.getItem(FREE_LLM_API_OFFER_DISMISSED) === "1";
  } catch {
    return false;
  }
}

export function PluginInstallJobsHost() {
  const setupComplete =
    useSystemConfig().data?.generalSettings.onboardingCompletedAt != null;
  const { blocksOtherOffers } = useCustomInstructionsReview();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useState(offerDismissed);
  const [offerOpen, setOfferOpen] = useState(false);
  const offer = useCallback(() => {
    if (!dismissed) setOfferOpen(true);
  }, [dismissed]);
  const dismissPermanently = () => {
    setDismissed(true);
    setOfferOpen(false);
    try {
      window.localStorage.setItem(FREE_LLM_API_OFFER_DISMISSED, "1");
    } catch {
      return;
    }
  };
  const action = usePluginNotificationAction();
  const queryClient = useQueryClient();
  const { data: jobs } = usePluginInstallJobs();
  const { mutate: cancelJob } = useCancelPluginInstallJob();
  const seenStates = useRef(new Map<string, PluginInstallJobState>());

  useEffect(() => {
    if (jobs === undefined) return;
    reportPluginInstallJobs({
      jobs,
      seenStates: seenStates.current,
      queryClient,
      cancelJob,
      action,
      onInstalled: offer,
    });
  }, [cancelJob, jobs, queryClient, action, offer]);

  return (
    <FreeLlmApiInstallOffer
      open={
        offerOpen &&
        setupComplete &&
        !blocksOtherOffers &&
        !jobs?.some(isActivePluginInstallJob)
      }
      onLater={() => setOfferOpen(false)}
      onNever={dismissPermanently}
      onSetup={(prompt) => {
        dismissPermanently();
        void navigate(getRootComposeRoutePath(), {
          state: { focusPrompt: true, initialPrompt: prompt },
        });
      }}
    />
  );
}
