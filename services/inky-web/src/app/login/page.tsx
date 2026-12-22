import { LogIn } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import { Mascots } from "../mascots";
import LoginError from "./login-error";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false },
};

export default function LoginPage() {
  return (
    <main className="account-page">
      <Card className="border-2 pt-0 pb-8 text-center shadow-[5px_5px_0_var(--muted)]">
        <CardHeader className="flex flex-col items-center gap-2.5 px-0">
          <div className="starfield mb-3 h-[95px] w-full md:h-[125px]" aria-hidden><Mascots size={56} /></div>
          <h1>Sign in to Inky</h1>
          <CardDescription className="max-w-[32ch] px-2.5 leading-[1.6]">Use your GitHub account. Inky requests no repository access.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Suspense>
            <LoginError />
          </Suspense>
          <Button className="w-full" size="lg" asChild>
            <a href="/api/v1/auth/github"><LogIn aria-hidden /> Sign in with GitHub</a>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
