import type { Metadata } from "next";
import Image from "next/image";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import Account from "./account";

export const metadata: Metadata = {
  title: "App",
  robots: { index: false },
};

export default function AppPage() {
  return (
    <main>
      <Card>
        <CardHeader>
          <h1 className="flex items-center gap-2"><Image src="/inky.svg" alt="" width={24} height={24} /> Inky</h1>
        </CardHeader>
        <CardContent className="space-y-5">
          <Account />
        </CardContent>
      </Card>
    </main>
  );
}
