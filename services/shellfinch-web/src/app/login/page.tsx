import { Bird, LogIn } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";
import LoginError from "./login-error";

export const metadata: Metadata = {
  title: "Sign in",
  robots: { index: false },
};

export default function LoginPage() {
  return (
    <main>
      <Card>
        <CardHeader>
          <Bird className="mb-2 size-8 text-primary" aria-hidden />
          <h1>Sign in to Shellfinch</h1>
          <CardDescription>Use your GitHub account. Shellfinch requests no repository access.</CardDescription>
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
