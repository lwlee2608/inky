import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Image from "next/image";
import { Button } from "@/components/ui/button";
import Users from "./users";

export const metadata: Metadata = {
  title: "Admin console",
  robots: { index: false },
};

export default function AdminPage() {
  return (
    <>
      <header className="border-b-2">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-5">
          <a href="/" className="flex items-center gap-[9px] font-display text-[26px] font-semibold tracking-[-0.035em] md:text-[30px]">
            <Image src="/inky.svg" alt="" width={36} height={36} />
            <Image src="/pinky.svg" alt="" width={36} height={36} /> Inky
          </a>
          <span className="hidden text-sm text-muted-foreground sm:inline">/</span>
          <span className="hidden text-sm text-muted-foreground sm:inline">Admin console</span>
          <Button asChild variant="link" className="ml-auto px-0 has-[>svg]:px-0">
            <a href="/app"><ArrowLeft aria-hidden /> Back to the app</a>
          </Button>
        </div>
      </header>
      <main className="max-w-6xl space-y-7 py-8 sm:py-10">
        <h1 className="activity-title flex items-center gap-6 text-[clamp(36px,4vw,52px)] leading-[1.05]">User activity</h1>
        <Users />
      </main>
    </>
  );
}
