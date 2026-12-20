import { ArrowRight } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function LandingPage() {
  return (
    <main className="max-w-xl space-y-6">
      <p className="flex items-center gap-2 font-semibold">
        <Image src="/inky.svg" alt="" width={24} height={24} /> Inky
      </p>
      <h1 className="text-4xl text-balance sm:text-5xl">Your Pi sessions, on your phone</h1>
      <p className="leading-relaxed text-muted-foreground sm:text-lg">
        Inky lets you pick up a live Pi session when you leave your desk.
        Follow replies, check tool activity, and answer questions from your
        phone. Pi stays on your computer.
      </p>
      <Button size="lg" asChild>
        <Link href="/app">Open the app <ArrowRight aria-hidden /></Link>
      </Button>
    </main>
  );
}
