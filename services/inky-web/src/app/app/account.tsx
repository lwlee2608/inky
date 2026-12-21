"use client";

import { LogOut, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { useState, useSyncExternalStore } from "react";
import { useForeground } from "../use-foreground";
import Scanner from "./scanner";
import { recall, remember } from "./navigation";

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
  const [failedView, setFailedView] = useState<string | null>(() => {
    try { return sessionStorage.getItem(failureKey); } catch { return null; }
  });
  const [signingOut, setSigningOut] = useState(false);

  const mobile = useSyncExternalStore(subscribe, () => matchMedia(narrow).matches, () => false);
  const view = user?.pairing?.view;
  const checking = !user && !loadError;
  const logoutFailed = !checking && failedView === (view ?? "");

  function dismissFailure() {
    setFailedView(null);
    try { sessionStorage.removeItem(failureKey); } catch { /* Storage is optional. */ }
  }

  async function signOut() {
    setSigningOut(true);
    dismissFailure();
    if (mobile && user?.pairing) remember(undefined, recall(user.pairing));
    try {
      const response = await fetch("/api/v1/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      location.replace("/login");
    } catch {
      setFailedView(view ?? "");
      try { if (mobile && view) sessionStorage.setItem(failureKey, view); } catch { /* Storage is optional. */ }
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
      <Scanner mobile={mobile} actions={actions} dismissFailure={logoutFailed ? dismissFailure : undefined}
        session={user?.pairing && { ...user.pairing, username: user.username }} />
    )}
    {!fullScreen && actions}
  </>;
}
