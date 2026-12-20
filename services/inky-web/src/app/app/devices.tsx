import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { inventory, resetIdentity } from "@/lib/devices";
import type { Session } from "@/lib/scan";

export default function Devices({ session }: { session: Session }) {
  const [list, setList] = useState<Awaited<ReturnType<typeof inventory>>>();
  const [remove, setRemove] = useState("");
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    inventory(session, controller.signal).then(setList).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [session]);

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
      return <div key={id} className="space-y-2 border-t pt-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p>{name}</p>
            {id === list.phone && <p className="text-sm text-primary">This browser</p>}
            {list.linked.has(id) && <p className="text-sm text-primary">Linked to this browser</p>}
          </div>
          {remove !== id && <Button variant="outline" disabled={busy} aria-label={`Remove ${name}`} onClick={() => setRemove(id)}>Remove</Button>}
        </div>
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
