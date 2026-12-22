import { ArrowRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import SessionArt from "./session-art";

export default function LandingPage() {
  return (
    <main className="max-w-[790px] space-y-6 pt-[clamp(32px,7vh,80px)] text-center max-md:pb-9">
      <p className="flex items-center justify-center gap-[9px] font-display text-[30px] font-semibold tracking-[-0.035em]">
        <Image src="/inky.svg" alt="" width={36} height={36} />
        <Image src="/pinky.svg" alt="" width={36} height={36} /> Pi-Inky
      </p>
      <h1 className="mx-auto mb-[22px] max-w-[18ch] text-[clamp(38px,6vw,72px)] leading-[1.02] text-balance">Your Pi sessions, on your phone</h1>
      <p className="mx-auto mb-7 max-w-[51ch] leading-[1.65] text-muted-foreground md:text-[17px]">
        Inky lets you pick up a live Pi session when you leave your desk.
        Follow replies, check tool activity, and answer questions from your
        phone. Pi stays on your computer.
      </p>
      <Button size="lg" asChild>
        <Link href="/app">Open the app <ArrowRight aria-hidden /></Link>
      </Button>
      <p className="text-sm text-muted-foreground">
        Install the pi-inky extension on your computer:
        <code className="mt-2 block text-foreground select-all">pi install npm:@lwlee2608/pi-inky</code>
      </p>
      <SessionArt />
    </main>
  );
}
