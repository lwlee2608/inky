import type { Metadata } from "next";
import { Suspense } from "react";
import LoginError from "./login-error";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false },
};

export default function LoginPage() {
  return (
    <main>
      <h1>Sign in to Shellfinch</h1>
      <p>Use your GitHub account. Shellfinch requests no repository access.</p>
      <Suspense>
        <LoginError />
      </Suspense>
      <a className="action" href="/api/v1/auth/github">Sign in with GitHub</a>
    </main>
  );
}
