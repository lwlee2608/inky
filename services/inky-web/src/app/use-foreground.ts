import { useEffect, useState } from "react";
import { flushSync } from "react-dom";

type Result<T> = { data?: T; error?: string; asOf?: string; viewID?: string };

// Never reuse an account or user list after a tab switch or history restore.
export function useForeground<T>(path: string, method: "GET" | "POST") {
  const [result, setResult] = useState<Result<T>>({});

  useEffect(() => {
    let active: AbortController | undefined;

    function hide() {
      active?.abort();
      active = undefined;
      // Clear private content before the browser freezes a history entry.
      flushSync(() => setResult(({ viewID }) => ({ viewID })));
    }

    async function show() {
      if (document.visibilityState !== "visible" || active) return;
      active = new AbortController();
      const { signal } = active;
      try {
        const response = await fetch(path, { method, cache: "no-store", signal });
        if (signal.aborted) return;
        if (response.status === 401) return location.replace("/login");
        if (response.status === 403) {
          setResult({ error: "Access denied." });
          return;
        }
        if (!response.ok) throw new Error();
        const data: T = await response.json();
        const asOf = new Date(response.headers.get("Date") ?? Date.now()).toISOString();
        const viewID = response.headers.get("X-Inky-View") || undefined;
        if (!signal.aborted) setResult({ data, asOf, viewID });
      } catch {
        if (!signal.aborted) setResult({ error: "Could not load this page." });
      }
    }

    function refocus() {
      // Two windows can stay visible while the session changes in one of them.
      hide();
      void show();
    }

    function visibilityChanged() {
      if (document.visibilityState === "visible") void show();
      else hide();
    }

    void show();
    document.addEventListener("visibilitychange", visibilityChanged);
    window.addEventListener("blur", hide);
    window.addEventListener("focus", refocus);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      active?.abort();
      document.removeEventListener("visibilitychange", visibilityChanged);
      window.removeEventListener("blur", hide);
      window.removeEventListener("focus", refocus);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, [path, method]);

  return result;
}
