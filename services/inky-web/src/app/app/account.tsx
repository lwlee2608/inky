"use client";

import { LogOut, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { useState, useSyncExternalStore } from "react";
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
  const [failedView, setFailedView] = useState<string | null>(() => {
    try { return sessionStorage.getItem(failureKey); } catch { return null; }
  });
  const [signingOut, setSigningOut] = useState(false);

  const mobile = useSyncExternalStore(subscribe, () => matchMedia(narrow).matches, () => false);
  const view = user?.pairing?.view;
  const checking = !user && !loadError;
  const logoutFailed = !checking && !signingOut && failedView !== null && (!view || !failedView || failedView === view);

  function dismissFailure() {
    setFailedView(null);
    try { sessionStorage.removeItem(failureKey); } catch { /* Storage is optional. */ }
  }

  async function signOut() {
    setSigningOut(true);
    const previous = mobile ? forgetOnLogout() : undefined;
    const attempted = view ?? previous ?? failedView ?? "";
    // Preserve the block across reloads, including an interrupted retry.
    try { if (mobile) sessionStorage.setItem(failureKey, attempted); } catch { /* Storage is optional. */ }
    try {
      const response = await fetch("/api/v1/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      dismissFailure();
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
      <Scanner mobile={mobile} actions={actions} dismissFailure={logoutFailed ? dismissFailure : undefined}
        session={user?.pairing && { ...user.pairing, username: user.username }} />
    )}
    {!fullScreen && actions}
  </>;
}
