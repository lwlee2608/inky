import { useEffect, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { inventory, resetIdentity } from "@/lib/devices";
import Terminals, { type Draft } from "./terminals";
import type { Session } from "@/lib/scan";

function usePresence({ account, view }: Session, enabled: boolean) {
  const [online, setOnline] = useState<Set<string>>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function refresh() {
      try {
        const response = await fetch("/api/v1/pair/presence", {
          method: "POST", headers: { "X-Inky-View": view, "X-Inky-Account": account },
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        });
        if (signal.aborted) return;
        if (response.status === 401) return location.replace("/login");
        if (!response.ok) throw new Error();
        const keys: string[] = await response.json();
        if (!signal.aborted) setOnline(new Set(keys));
      } catch {
        if (!signal.aborted) setOnline(undefined);
      }
      if (!signal.aborted) timer = window.setTimeout(refresh, 1500);
    }
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [account, view, enabled]);
  return online;
}

export type Choice = { account: string; view: string; invitation: string; id: string };
type Props = { session: Session; choice?: Choice; setChoice: (choice?: Choice) => void };

export default function Devices({ session, choice, setChoice }: Props) {
  const [list, setList] = useState<Awaited<ReturnType<typeof inventory>>>();
  // Devices is keyed by sign-in. Retain only the active selection's unsent
  // draft across poll failures; Terminals also verifies its grant on reconnect.
  const [draft, setDraft] = useState<Draft>();
  const [remove, setRemove] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const online = usePresence(session, !busy && !error && !!list?.devices.some(d => d.kind === "computer"));
  // Online keys alone cannot distinguish disconnection from revocation or
  // forgetting a phone. Recheck receipts less often, even while Pi is offline.
  const loaded = !!list;
  useEffect(() => {
    if (busy) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function refresh() {
      try {
        const next = await inventory(session, signal);
        if (signal.aborted) return;
        setList(next);
        setError(false);
      } catch {
        if (!signal.aborted) setError(true);
      }
      if (!signal.aborted) timer = window.setTimeout(refresh, 5000);
    }
    if (loaded) timer = window.setTimeout(refresh, 5000);
    else void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [session, busy, loaded]);

  async function reset() {
    setBusy(true);
    try { await resetIdentity(session); }
    catch { setError(true); setBusy(false); }
  }

  async function confirm() {
    setBusy(true);
    try {
      setList(await inventory(session, new AbortController().signal, remove));
      setRemove("");
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  if (draft && (!choice || choice.view !== session.view || choice.account !== session.account ||
      !list || !Array.from(list.linked.values()).some(link => link.invitation === choice.invitation))) setDraft(undefined);
  if (error) return <ErrorAlert message="Could not check devices. Reload to try again." retry="/app" />;
  if (!list) return <p role="status">Checking devices…</p>;
  return <section className="space-y-2 text-left" aria-label="Account devices">
    <h2 className="text-xl">Account devices</h2>
    {list.canReset ? <>
      <p className="text-sm">This browser’s key is invalid. Reset it to sign in and pair again. Other devices won’t change.</p>
      <Button variant="outline" disabled={busy} onClick={reset}>Reset browser key and sign out</Button>
    </> : !list.phone && <p className="text-sm">Browser links unavailable. You can still remove devices.</p>}
    {!list.devices.length && <p>No devices yet.</p>}
    {list.devices.map(device => {
      const id = device.public;
      const name = `${device.kind === "computer" ? "Computer" : "Phone"} ${id.slice(2, 10)}`;
      const link = list.linked.get(id);
      const selected = link && choice?.account === session.account && choice.view === session.view &&
        choice.invitation === link.invitation ? choice.id : undefined;
      const Icon = device.kind === "computer" ? Monitor : Smartphone;
      return <div key={id} className="space-y-2 border-t pt-3">
        <div className="flex items-start gap-2">
          <Icon aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
          <div className="grow">
            <p className="font-medium">{name}</p>
            {id === list.phone && <p className="text-sm text-primary">This browser</p>}
            {list.linked.has(id) && <p className="text-sm text-primary">Linked to this browser</p>}
            {device.kind === "computer" && <p className="flex items-center gap-1.5 text-sm text-muted-foreground" role="status">
              {online && <span aria-hidden className={online.has(id) ? "size-2 bg-primary" : "size-2 border border-muted-foreground"} />}
              {!online ? "Status unavailable" : online.has(id) ? "Online" : "Offline"}
            </p>}
          </div>
          {remove !== id && <Button variant="ghost" className="h-11 px-2 text-muted-foreground" disabled={busy} aria-label={`Remove ${name}`} onClick={() => setRemove(id)}>Remove</Button>}
        </div>
        {!busy && link && online?.has(id) && <Terminals key={`${link.invitation}:${selected}`} session={session} link={link}
          draft={selected ? draft : undefined} setDraft={setDraft} selected={selected} select={id => {
            setDraft(undefined);
            setChoice(id ? { account: session.account, view: session.view, invitation: link.invitation, id } : undefined);
          }} />}
        {remove === id && <>
          <p>Remove all links for this device? {device.kind === "phone" && "This signs it out of Inky."}</p>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={confirm}>Remove device</Button>
            <Button variant="outline" disabled={busy} onClick={() => setRemove("")}>Keep device</Button>
          </div>
        </>}
      </div>;
    })}
  </section>;
}
