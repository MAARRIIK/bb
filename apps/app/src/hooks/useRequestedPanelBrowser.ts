import { useEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { appToast } from "@/components/ui/app-toast";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";

export function useRequestedPanelBrowser(
  open: (() => void) | null,
  isFocused: boolean,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const ru = useResolvedInterfaceLanguage() === "ru";
  const handled = useRef<string | null>(null);
  useEffect(() => {
    const search = new URLSearchParams(location.search);
    if (
      !isFocused ||
      search.get("panel") !== "browser" ||
      handled.current === location.key
    )
      return;
    handled.current = location.key;
    search.delete("panel");
    navigate(
      {
        pathname: location.pathname,
        search: search.toString(),
        hash: location.hash,
      },
      { replace: true, state: location.state },
    );
    if (open) open();
    else
      appToast.error(
        ru
          ? "Встроенный браузер доступен в настольной AI IDE."
          : "The built-in browser is available in the desktop AI IDE.",
      );
  }, [location, navigate, open, ru, isFocused]);
}
