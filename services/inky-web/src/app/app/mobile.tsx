import type { ReactNode } from "react";
import { ChevronLeft, Menu, Monitor, ScanLine, Smartphone, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Share } from "@/lib/remote";
import { Mascots } from "../mascots";
import { useSwipe, type Navigation } from "./navigation";

export type ComputerName = { label: string; suffix?: string };

// Control lasts 12 hours at most, so the time alone is clear.
export function Deadline({ until }: { until: number }) {
  const date = new Date(until);
  return <>Control until <time dateTime={date.toISOString()}>{date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></>;
}

export function MobileChatHeader({ computer, current, open, back }: {
  computer: ComputerName; current: Share; open: Navigation["open"]; back?: () => void;
}) {
  return <header className="flex items-center gap-3 border-b bg-card p-2">
    {back ? <Button variant="ghost" className="h-11 px-2" onClick={back}><ChevronLeft /> Back</Button> :
      <Button variant="ghost" className="size-11" aria-label="Menu" onClick={() => open("drawer")}><Menu className="size-5" /></Button>}
    <div className="min-w-0 grow">
      <p className="flex flex-wrap gap-x-1 text-xs text-muted-foreground">
        <span className="flex min-w-0 max-w-full gap-1">
          <bdi className="truncate">{computer.label}</bdi>
          {computer.suffix && <span className="shrink-0 whitespace-nowrap">{computer.suffix}</span>}
        </span>
        <span className="shrink-0 whitespace-nowrap">/ #{current.id.slice(0, 8)}</span>
      </p>
      <p className="truncate font-medium"><bdi>{current.name}</bdi></p>
    </div>
    <div className="shrink-0 pr-2 text-right text-xs">
      <p className="text-primary">● Live</p>
      <p>{current.control ? <Deadline until={current.control.until} /> : "Read-only"}</p>
    </div>
  </header>;
}

export function Drawer({ mobile, nav: { screen, open }, children, actions, pair, username, linked, selected }: {
  mobile: boolean; nav: Navigation; children: ReactNode; actions: ReactNode; pair: ReactNode;
  username: string; linked: boolean; selected: boolean;
}) {
  const devices = screen === "devices";
  const pairing = !devices && (screen === "pair" || !linked);
  const swipe = useSwipe(right => { if (!right && !devices && !pairing && selected) open("chat"); });
  return <div className={mobile ? "terminal-drawer flex h-dvh flex-col overflow-y-auto text-left" : "contents"} {...(mobile ? swipe : {})}>
    {mobile && <header className="flex min-h-16 items-center justify-between gap-2 border-b px-4">
      <h2 className="text-2xl">{devices ? "Account devices" : pairing ? "Pair a computer" : "Shared terminals"}</h2>
      {(devices || (pairing && linked)) ?
        <Button variant="ghost" className="h-11" onClick={() => open("drawer")}><ChevronLeft /> Back</Button> :
        selected && screen === "drawer" && <Button variant="ghost" className="drawer-close h-11" onClick={() => open("chat")}><X /> Close</Button>}
    </header>}
    <div className={mobile ? "grow space-y-5 p-5" : "contents"}>
      {mobile && pairing && <>
        <div className="starfield h-24" aria-hidden><Mascots size={56} /></div>
        <p>Signed in as <strong className="text-primary">@{username}</strong></p>
        {pair}
      </>}
      {mobile && devices && linked && <Button variant="outline" className="h-11 w-full" onClick={() => open("drawer")}><Monitor /> Shared terminals</Button>}
      {children}
    </div>
    {mobile && <footer className="space-y-3 border-t bg-card p-5">
      {!pairing && <>
        <p className="text-sm text-muted-foreground">Signed in as <strong className="text-primary">@{username}</strong></p>
        <Button variant="ghost" className="h-11 w-full justify-start" onClick={() => open("pair")}><ScanLine /> Pair a computer</Button>
      </>}
      {!devices && <Button variant="ghost" className="h-11 w-full justify-start" onClick={() => open("devices")}><Smartphone /> Account devices</Button>}
      {actions}
    </footer>}
  </div>;
}
