import { useRef, type TouchEvent } from "react";
import type { Session } from "@/lib/scan";

export type Choice = Pick<Session, "account" | "view"> & { invitation: string; id: string };
export type Screen = "chat" | "drawer" | "devices" | "pair";
export type Navigation = { screen: Screen; open: (screen: Screen) => void };

// One pointer, not a history. It is only a hint for a fresh, authenticated
// subscription; neither the link nor any chat state comes from storage.
const last = "inky:last-terminal";
export function forgetOnLogout() {
  // A failed visit may leave no session to match. Discard the pointer
  // anyway, even if the tab closes before logout completes.
  try {
    const value = localStorage.getItem(last);
    localStorage.removeItem(last);
    const view = JSON.parse(value ?? "null")?.view;
    if (typeof view === "string") return view;
  } catch { /* Storage is optional. */ }
}

export function recall({ account, view }: Pick<Session, "account" | "view">): Choice | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(last) ?? "null");
    if (value?.account === account && value.view === view && typeof value.invitation === "string" &&
        typeof value.id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.id)) {
      return { account, view, invitation: value.invitation, id: value.id };
    }
  } catch { /* Storage is optional. */ }
}

export function remember(choice?: Choice, previous?: Choice) {
  try {
    if (choice) localStorage.setItem(last, JSON.stringify(choice));
    else if (previous && localStorage.getItem(last) === JSON.stringify(previous)) localStorage.removeItem(last);
  } catch { /* Keep the in-memory selection. */ }
}

export function useSwipe(move: (right: boolean) => void) {
  const start = useRef<React.Touch | null>(null);
  return {
    onTouchStart(event: TouchEvent) {
      start.current = event.touches.length === 1 && !(event.target as Element).closest("textarea,input,select,pre")
        ? event.touches[0] : null;
    },
    onTouchEnd(event: TouchEvent) {
      const origin = start.current;
      start.current = null;
      if (!origin) return;
      const end = event.changedTouches[0];
      const dx = end.clientX - origin.clientX;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(end.clientY - origin.clientY)) move(dx > 0);
    },
  };
}
