import { useLayoutEffect, useRef, type TouchEvent } from "react";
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
  try { localStorage.removeItem(last); } catch { /* Storage is optional. */ }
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
    else if (previous) {
      const saved = recall(previous);
      if (saved?.invitation === previous.invitation && saved.id === previous.id) localStorage.removeItem(last);
    }
  } catch { /* Keep the in-memory selection. */ }
}

// A software keyboard can shrink and pan only the visual viewport, not 100dvh.
export function useChatViewport(active: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const chat = ref.current;
    const viewport = window.visualViewport;
    if (!active || !chat || !viewport) return;
    const fit = () => {
      chat.style.height = `${viewport.height}px`;
      chat.style.top = `${viewport.offsetTop}px`;
    };
    const resize = () => {
      fit();
      const field = document.activeElement;
      if (chat.contains(field) && field?.matches("input, textarea")) field.scrollIntoView({ block: "nearest" });
    };
    fit();
    viewport.addEventListener("resize", resize);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", resize);
      viewport.removeEventListener("scroll", fit);
      chat.style.height = chat.style.top = "";
    };
  }, [active]);
  return ref;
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
