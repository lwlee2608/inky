import type { Metadata } from "next";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Mascots } from "../mascots";
import Account from "./account";
import "./mobile.css";

export const metadata: Metadata = {
  title: "App",
  robots: { index: false },
};

export default function AppPage() {
  return (
    <main className="account-page">
      <Card className="border-2 pt-0 pb-8 text-center shadow-[5px_5px_0_var(--muted)]">
        <CardHeader className="flex flex-col items-center gap-2.5 px-0">
          <div className="starfield mb-3 h-[95px] w-full md:h-[125px]" aria-hidden><Mascots size={56} /></div>
          <h1>Inky</h1>
        </CardHeader>
        <CardContent className="space-y-5">
          <Account />
        </CardContent>
      </Card>
    </main>
  );
}
