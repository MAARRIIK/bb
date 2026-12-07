import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  useSystemConfig,
  useSystemVersion,
} from "@/hooks/queries/system-queries";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import { BbHttpError, sdk } from "@/lib/sdk";
import { instructionsReviewStateSchema } from "../../../../../plugins/custom-instructions/review-schema";

export function useCustomInstructionsReview() {
  const config = useSystemConfig();
  const versionQuery = useSystemVersion();
  const { desktopInfo } = useDesktopUpdateInfo();
  const version = desktopInfo?.version ?? versionQuery.data?.currentVersion;
  const enabled =
    config.data?.generalSettings.onboardingCompletedAt != null && !!version;
  const profile = useQuery({
    queryKey: ["personal-profile-instructions-status"],
    enabled,
    queryFn: () => sdk.system.personalProfileStatus(),
    refetchIntervalInBackground: true,
    retry: false,
    refetchInterval: (query) =>
      query.state.status === "error" || query.state.data?.instructionsReady
        ? false
        : 1000,
  });
  const ready =
    profile.data?.instructionsReady === true ||
    (profile.error instanceof BbHttpError && profile.error.status === 404);
  const queryKey = [
    "custom-instructions-review",
    version ?? null,
    profile.data?.version ?? null,
  ];
  const review = useQuery({
    queryKey,
    enabled: enabled && ready,
    queryFn: () =>
      sdk.plugins.callRpc({
        pluginId: "custom-instructions",
        method: "review.get",
        input: {},
        outputSchema: instructionsReviewStateSchema,
      }),
    retry: false,
  });
  const state = review.data;
  const open =
    enabled &&
    ready &&
    state !== undefined &&
    (state.reviewedVersion === null ||
      (state.remindOnUpdate && state.reviewedVersion !== version));
  const settled = ready && !review.isPending;
  const offerWindow = useMemo(
    () => ({ open, settled, version }),
    [open, settled, version],
  );
  const [allowedWindow, setAllowedWindow] = useState<typeof offerWindow | null>(
    null,
  );
  useEffect(() => {
    if (!settled || open) return;
    const timer = window.setTimeout(() => setAllowedWindow(offerWindow), 280);
    return () => window.clearTimeout(timer);
  }, [open, settled, offerWindow]);
  return {
    version,
    queryKey,
    review,
    open,
    blocksOtherOffers:
      enabled && (!settled || open || allowedWindow !== offerWindow),
  };
}
