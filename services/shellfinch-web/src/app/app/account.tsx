"use client";

import { useEffect, useState } from "react";

type User = { username: string; createdAt: string };

export default function Account() {
  const [user, setUser] = useState<User>();
  const [error, setError] = useState("");
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function checkSession() {
      try {
        const response = await fetch("/api/v1/auth/session", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (response.status === 401) return location.replace("/login");
        if (!response.ok) throw new Error();
        setUser(await response.json());
      } catch {
        if (!controller.signal.aborted) setError("Could not check your session.");
      }
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) location.reload();
    }
    void checkSession();
    window.addEventListener("pageshow", restore);
    return () => {
      controller.abort();
      window.removeEventListener("pageshow", restore);
    };
  }, []);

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

  if (!user) {
    return error ? (
      <p role="alert">{error} <a href="/app">Retry</a></p>
    ) : <p role="status">Checking your session…</p>;
  }

  return (
    <>
      <p>Signed in as <strong>@{user.username}</strong></p>
      <p>Joined <time dateTime={user.createdAt}>{user.createdAt.slice(0, 10)}</time> (UTC)</p>
      {error && <p role="alert">{error}</p>}
      <button className="action" disabled={signingOut} onClick={signOut}>
        {signingOut ? "Signing out…" : "Sign out"}
      </button>
    </>
  );
}
