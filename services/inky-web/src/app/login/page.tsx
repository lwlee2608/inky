import { LogIn } from "lucide-react";
import Image from "next/image";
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
          <Image src="/inky.svg" alt="" width={32} height={32} className="mb-2" />
          <h1>Sign in to Inky</h1>
          <CardDescription>Use your GitHub account. Inky requests no repository access.</CardDescription>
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
