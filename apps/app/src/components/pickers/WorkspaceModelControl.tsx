import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";

const WorkspaceModelControlContext = createContext<{
  ownerId: string;
  anchorRef: RefObject<HTMLSpanElement | null>;
  hasAccountControl: boolean;
  existingThread: boolean;
  setAccountTarget: (target: HTMLDivElement | null) => void;
} | null>(null);

export function useWorkspaceModelControl() {
  return useContext(WorkspaceModelControlContext);
}

export function WorkspaceModelControl({
  children,
  accountControl,
  existingThread = false,
}: {
  children: ReactNode;
  accountControl: ReactNode;
  existingThread?: boolean;
}) {
  const [target, setAccountTarget] = useState<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const ownerId = useId();
  const [host] = useState(() =>
    typeof document === "undefined" ? null : document.createElement("span"),
  );
  const value = useMemo(
    () => ({
      ownerId,
      existingThread,
      anchorRef,
      hasAccountControl:
        accountControl !== null && accountControl !== undefined,
      setAccountTarget,
    }),
    [accountControl, ownerId, existingThread],
  );
  useLayoutEffect(() => {
    if (!host || !target) return;
    target.append(host);
    return () => host.remove();
  }, [host, target]);
  return (
    <WorkspaceModelControlContext.Provider value={value}>
      <span ref={anchorRef} data-workspace-model-control="">
        {children}
        {host ? createPortal(accountControl, host) : null}
      </span>
    </WorkspaceModelControlContext.Provider>
  );
}
