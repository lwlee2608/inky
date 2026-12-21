import { useCallback, useEffect, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { inventory, resetIdentity } from "@/lib/devices";
import Terminals, { type Draft } from "./terminals";
import type { Session } from "@/lib/scan";
import { Drawer } from "./mobile";
import type { Choice, Navigation } from "./navigation";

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

type Props = { session: Session; choice?: Choice; setChoice: (choice?: Choice) => void;
  mobile: boolean; nav: Navigation; actions: React.ReactNode; pair: React.ReactNode;
  checkReceipt?: (invitations: Set<string>) => void;
  draft?: Draft; setDraft: React.Dispatch<React.SetStateAction<Draft | undefined>> };

export default function Devices({ session, choice, setChoice, draft, setDraft, mobile, nav, actions, pair, checkReceipt }: Props) {
  const [list, setList] = useState<Awaited<ReturnType<typeof inventory>>>();
  const [hosts, setHosts] = useState(() => new Map<string, string>());
  const registerHost = useCallback((invitation: string, hostname: string) => {
    setHosts(prev => new Map(prev).set(invitation, hostname));
    return () => setHosts(prev => {
      const next = new Map(prev);
      next.delete(invitation);
      return next;
    });
  }, []);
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

  useEffect(() => {
    if (list) checkReceipt?.(list.invitations);
  }, [list, checkReceipt]);
  useEffect(() => {
    if (list && choice && !list.invitations.has(choice.invitation)) setChoice(undefined);
  }, [list, choice, setChoice]);
  if (error || !list) return <div className={mobile ? "space-y-5 p-5" : undefined}>
    {error ? <ErrorAlert message="Could not check devices. Reload to try again." retry="/app" /> : <p role="status">Checking devices…</p>}
    {mobile && error && pair}
    {mobile && actions}
  </div>;
  const counts = new Map<string, number>();
  for (const hostname of hosts.values()) {
    const key = hostname.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const manage = !mobile || nav.screen === "devices";
  const pairing = mobile && !manage && (nav.screen === "pair" || !list.linked.size);
  return <Drawer mobile={mobile} nav={nav} actions={actions} pair={pair} username={session.username}
    linked={!!list.linked.size} selected={!!choice}>
    {pairing && list.canReset && <p>This browser’s key is invalid. Go to Account devices → Reset browser key and sign out.</p>}
    {pairing && !list.phone && !list.canReset && <p>Browser links unavailable. You can still remove devices.</p>}
    <section className="space-y-2 text-left" aria-label={manage ? "Account devices" : "Computers"} hidden={pairing}>
    {!mobile && <h2 className="text-xl">Account devices</h2>}
    {manage && <>
    {list.canReset ? <>
      <p className="text-sm">This browser’s key is invalid. Reset it to sign in and pair again. Other devices won’t change.</p>
      <Button variant="outline" disabled={busy} onClick={reset}>Reset browser key and sign out</Button>
    </> : !list.phone && <p className="text-sm">Browser links unavailable. You can still remove devices.</p>}
    {!list.devices.length && <p>No devices yet.</p>}
    </>}
    {list.devices.map(device => {
      const id = device.public;
      const link = list.linked.get(id);
      const hostname = link && hosts.get(link.invitation);
      const short = id.slice(2, 10);
      const label = hostname ?? (device.kind === "computer" ? "Computer" : "Phone");
      const suffix = !hostname ? short : counts.get(hostname.toLowerCase()) === 1 ? undefined : `· ${short}`;
      const name = suffix ? `${label} ${suffix}` : label;
      if (!manage && !link) return null;
      const selected = link && choice?.account === session.account && choice.view === session.view &&
        choice.invitation === link.invitation ? choice.id : undefined;
      const Icon = device.kind === "computer" ? Monitor : Smartphone;
      return <div key={id} className="space-y-2 border-t pt-3">
        <div className="drawer-row flex items-start gap-2">
          <Icon aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 grow">
            {device.kind === "computer" ? <h3 className="wrap-anywhere font-medium"><bdi>{name}</bdi></h3> :
              <p className="font-medium">{name}</p>}
            {id === list.phone && <p className="text-sm text-primary">This browser</p>}
            {manage && list.linked.has(id) && <p className="text-sm text-primary">Linked to this browser</p>}
            {device.kind === "computer" && <p className="flex items-center gap-1.5 text-sm text-muted-foreground" role="status">
              {online && <span aria-hidden className={online.has(id) ? "size-2 bg-primary" : "size-2 border border-muted-foreground"} />}
              {!online ? "Status unavailable" : online.has(id) ? "Online" : "Offline"}
            </p>}
          </div>
          {manage && remove !== id && <Button variant="ghost" className="h-11 px-2 text-muted-foreground" disabled={busy} aria-label={`Remove ${name}`} onClick={() => setRemove(id)}>Remove</Button>}
        </div>
        {!busy && link && online?.has(id) && <Terminals key={link.invitation} session={session} link={link}
          registerHost={registerHost} computerName={{ label, suffix }} nav={mobile ? nav : undefined}
          draft={selected ? draft : undefined} setDraft={setDraft} selected={selected} select={id => {
            if (mobile && id && id === selected) return setChoice(choice);
            setChoice(id ? { account: session.account, view: session.view, invitation: link.invitation, id } : undefined);
          }} />}
        {manage && remove === id && <>
          <p>Remove all links for this device? {device.kind === "phone" && "This signs it out of Inky."}</p>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={confirm}>Remove device</Button>
            <Button variant="outline" disabled={busy} onClick={() => setRemove("")}>Keep device</Button>
          </div>
        </>}
      </div>;
    })}
    </section>
  </Drawer>;
}
