import { useCallback, useEffect, useRef } from "react";
export function useOperationLifetime() {
  const current = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    current.current = controller;
    return () => controller.abort();
  }, []);
  return useCallback(() => !current.current.signal.aborted, []);
}
