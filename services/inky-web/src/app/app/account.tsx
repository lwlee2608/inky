"use client";

import { LogOut, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { useState, useSyncExternalStore } from "react";
import { useForeground } from "../use-foreground";
import Scanner from "./scanner";

type User = { username: string; createdAt: string; admin: boolean; pairing?: { view: string; account: string } };

const narrow = "(width < 48rem)";
function subscribe(change: () => void) {
  const media = matchMedia(narrow);
  media.addEventListener("change", change);
  return () => media.removeEventListener("change", change);
}

export default function Account() {
  const { data: user, error: loadError } = useForeground<User>("/api/v1/auth/visit", "POST");
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    setSigningOut(true);
    setError("");
    try {
      const response = await fetch("/api/v1/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error();
      location.replace("/login");
    } catch {
      setError("Could not sign out. Please try again.");
      setSigningOut(false);
    }
  }

  const checking = !user && !loadError;
  const mobile = useSyncExternalStore(subscribe, () => matchMedia(narrow).matches, () => false);
  const fullScreen = mobile && !!user?.pairing && !signingOut;
  const actions = (
    <>
      {user?.admin && (
        <Button size="lg" className="w-full" asChild>
          <a href="/admin"><Users aria-hidden /> Admin console</a>
        </Button>
      )}
      {loadError && <ErrorAlert message={loadError} retry="/app" />}
      {error && <ErrorAlert message={error} />}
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
      <Scanner mobile={mobile} actions={actions} session={user?.pairing && { ...user.pairing, username: user.username }} />
    )}
    {!fullScreen && actions}
  </>;
}
