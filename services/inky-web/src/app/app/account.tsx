"use client";

import { LogOut, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useForeground } from "../use-foreground";
import Scanner from "./scanner";
import { forgetOnLogout } from "./navigation";

type User = { username: string; createdAt: string; admin: boolean; pairing?: { view: string; account: string } };

const failureKey = "inky:logout-failed";
const narrow = "(width < 48rem)";
function subscribe(change: () => void) {
  const media = matchMedia(narrow);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

export default function Account() {
  const { data: user, error: loadError } = useForeground<User>("/api/v1/auth/visit", "POST");
  const [failedView, setFailedView] = useState<string | User | null>(() => {
    try { return sessionStorage.getItem(failureKey); } catch { return null; }
  });
  const [signingOut, setSigningOut] = useState(false);

  const mobile = useSyncExternalStore(subscribe, () => matchMedia(narrow).matches, () => false);
  const view = user?.pairing?.view;
  const checking = !user && !loadError;
  // An offline visit may leave the sign-in unknown. Bind the failure once,
  // then discard it rather than carrying it into a different sign-in.
  // Without pairing there is no view ID. Only the exact visit that
  // attempted logout can display its error, and it stays in memory.
  if (!signingOut && failedView !== null) {
    if (typeof failedView !== "string") {
      if (failedView !== user) setFailedView(null);
    } else if (user && failedView !== view) {
      setFailedView(failedView === "" && view ? view : null);
    }
  }
  const logoutFailed = !checking && !signingOut && failedView !== null;
  useLayoutEffect(() => {
    if (signingOut) return;
    try {
      if (typeof failedView !== "string") sessionStorage.removeItem(failureKey);
      else sessionStorage.setItem(failureKey, failedView);
    } catch { /* Storage is optional. */ }
  }, [failedView, signingOut]);

  async function signOut() {
    setSigningOut(true);
    forgetOnLogout();
    const attempted = view ?? user ?? "";
    // Preserve the block across reloads, including an interrupted retry.
    try { if (typeof attempted === "string") sessionStorage.setItem(failureKey, attempted); } catch { /* Storage is optional. */ }
    try {
      const response = await fetch("/api/v1/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      try { sessionStorage.removeItem(failureKey); } catch { /* Storage is optional. */ }
      location.replace("/login");
    } catch {
      setFailedView(attempted);
      setSigningOut(false);
    }
  }

  const fullScreen = mobile && !!user?.pairing && !signingOut;
  const actions = (
    <>
      {user?.admin && (
        <Button size="lg" className="w-full" asChild>
          <a href="/admin"><Users aria-hidden /> Admin console</a>
        </Button>
      )}
      {loadError && <ErrorAlert message={loadError} retry="/app" />}
      {logoutFailed && <ErrorAlert message="Could not sign out. Please try again." />}
      {!checking && (
        <Button variant="outline" size="lg" className="w-full" disabled={signingOut} onClick={signOut}>
          <LogOut aria-hidden /> {signingOut ? "Signing out…" : "Sign out"}
        </Button>
      )}
    </>
  );
  return <>
    {checking && <p role="status">Checking your session…</p>}
    {user && !fullScreen && (
      <div className="space-y-1">
        <p>Signed in as <strong className="text-primary">@{user.username}</strong></p>
        <p className="text-sm text-muted-foreground">
          Joined <time dateTime={user.createdAt}>{user.createdAt.slice(0, 10)}</time> (UTC)
        </p>
      </div>
    )}
    {!signingOut && (checking || user?.pairing) && (
      <Scanner mobile={mobile} actions={actions} dismissFailure={logoutFailed ? () => setFailedView(null) : undefined}
        session={user?.pairing && { ...user.pairing, username: user.username }} />
    )}
    {!fullScreen && actions}
  </>;
}
