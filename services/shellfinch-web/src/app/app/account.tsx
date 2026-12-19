"use client";

import { useState } from "react";
import { useForeground } from "../use-foreground";

type User = { username: string; createdAt: string; admin: boolean };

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

  if (!user && !loadError) return <p role="status">Checking your session…</p>;

  return (
    <>
      {user ? (
        <>
          <p>Signed in as <strong>@{user.username}</strong></p>
          <p>Joined <time dateTime={user.createdAt}>{user.createdAt.slice(0, 10)}</time> (UTC)</p>
          {user.admin && <p><a href="/admin">Admin console</a></p>}
        </>
      ) : (
        <p role="alert">{loadError} <a href="/app">Retry</a></p>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="action" disabled={signingOut} onClick={signOut}>
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
    </>
  );
}
