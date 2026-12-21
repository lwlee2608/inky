import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Devices from "./devices";
import { deferChoice, recall, remember, type Choice, type Screen } from "./navigation";
import type { Draft } from "./terminals";
import { ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { compare, type Comparison, type Session } from "@/lib/scan";

async function scan(video: HTMLVideoElement, stream: MediaStream, signal: AbortSignal) {
  const stop = () => stream.getTracks().forEach(track => track.stop());
  try {
    signal.throwIfAborted();
    video.srcObject = stream;
    await video.play();
    const { default: jsQR } = await import("jsqr");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.floor(video.videoWidth * scale);
    canvas.height = Math.floor(video.videoHeight * scale);
    const { width: w, height: h } = canvas;
    while (!signal.aborted && stream.active) {
      ctx.drawImage(video, 0, 0, w, h);
      const code = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: "dontInvert" });
      if (code) return code.data;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error();
  } finally {
    stop();
    if (video.srcObject === stream) video.srcObject = null;
  }
}

type Attempt = { session: Session; controller: AbortController; stream?: MediaStream };

export default function Scanner({ session, mobile, actions, dismissFailure }: {
  session?: Session; mobile: boolean; actions: React.ReactNode; dismissFailure?: () => void;
}) {
  const [view, setView] = useState<string>();
  const [screen, open] = useState<Screen>("chat");
  const [receipt, setReceipt] = useState<string>();
  const [choice, setChoice] = useState<Choice>();
  const [draft, setDraft] = useState<Draft>();
  // Survive foreground checks in memory. Only a fresh mobile visit reads
  // storage, never a resize or a return from another tab.
  if (session && session.view !== view) {
    setView(session.view);
    setReceipt(undefined);
    setChoice(mobile && !dismissFailure ? recall(session) : undefined);
    setDraft(undefined);
    open("chat");
  }
  // Persistence belongs to the visit, not the current orientation. A
  // desktop-only visit opts in only if it later enters the mobile layout.
  const mobileView = useRef<string | undefined>(undefined);
  const desktopEdit = useRef<{ view: string; sync?: () => void } | undefined>(undefined);
  useLayoutEffect(() => {
    if (!mobile || !session || mobileView.current === session.view) return;
    mobileView.current = session.view;
    if (desktopEdit.current?.view === session.view) desktopEdit.current.sync?.();
    desktopEdit.current = undefined;
  }, [mobile, session]);

  function choose(next?: Choice) {
    if (mobileView.current === view) remember(next, choice);
    else if (session) desktopEdit.current = { view: session.view, sync: deferChoice(session, next) };
    setChoice(next);
    // An explicit tap on the same choice updates storage, not the draft.
    if (next !== choice) setDraft(undefined);
    if (next) {
      setReceipt(undefined);
      dismissFailure?.();
      open("chat");
    }
  }
  const video = useRef<HTMLVideoElement>(null);
  const [attempt, setAttempt] = useState<Attempt>();
  const [status, setStatus] = useState<"ready" | "camera" | "checking" | Comparison>("ready");
  const [error, setError] = useState("");

  function cancel(message = "") {
    setAttempt(undefined);
    setStatus("ready");
    setError(message);
  }

  const controller = attempt?.controller;
  useLayoutEffect(() => {
    if (!controller) return;
    const { signal } = controller;
    const leave = () => { controller.abort(); cancel(); };
    window.addEventListener("pagehide", leave, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") leave();
    }, { signal });
    return () => controller.abort();
  }, [controller]);

  // useForeground clears the session synchronously on blur. Permission can
  // arrive before focus returns or while the new visit is still in flight.
  const foreground = useRef(session);
  const retry = useRef<AbortController | null>(null);
  useLayoutEffect(() => { foreground.current = session; }, [session]);
  const same = session && session.view === attempt?.session.view && session.account === attempt.session.account;
  useEffect(() => {
    if (!same || !attempt || status !== "camera" || !video.current) return;
    if (retry.current === attempt.controller) {
      retry.current = null;
      void capture(attempt.session, attempt.controller, false);
      return;
    }
    if (!attempt.stream) return;
    const { signal } = attempt.controller;
    scan(video.current, attempt.stream, signal).then(qr => {
      if (signal.aborted) return;
      setStatus("checking");
      compare(qr, attempt.session, signal, result => {
        if (result && "refresh" in result) {
          cancel();
          setReceipt(result.refresh);
        } else if (result) setStatus(result);
        else cancel("Scan ended or could not be verified. In Pi, run /inky and choose Link a phone for a new QR code.");
      });
    }).catch(() => { if (!signal.aborted) cancel("Camera unavailable. Please try again."); });
  }, [attempt, same, status]);

  function start() {
    if (!session) return;
    const controller = new AbortController();
    open("pair");
    setReceipt(undefined);
    setAttempt({ session, controller });
    setStatus("camera");
    setError("");
    void capture(session, controller, true);
  }

  async function capture(session: Session, controller: AbortController, canRetry: boolean) {
    const { signal } = controller;
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    } catch {
      if (!signal.aborted) cancel("Camera unavailable. Allow camera access in site settings, then try again.");
      return;
    }
    try {
      const stop = () => stream.getTracks().forEach(track => track.stop());
      if (signal.aborted) return stop();
      if (foreground.current?.view !== session.view || foreground.current.account !== session.account) {
        stop();
        if (canRetry) retry.current = controller;
        else cancel("Camera paused. Please try again.");
        return;
      }
      signal.addEventListener("abort", stop, { once: true });
      window.addEventListener("blur", () => { controller.abort(); cancel(); }, { signal });
      // Cookies may have changed in another window without a focus event.
      const response = await fetch("/api/v1/auth/session", { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      const current = response.ok && (await response.json()).pairing;
      if (signal.aborted) return;
      if (current?.view !== session.view || current.account !== session.account) {
        controller.abort();
        location.reload();
        return;
      }
      setAttempt({ session, controller, stream });
    } catch {
      if (!signal.aborted) cancel("Could not check your session. Please try again.");
    }
  }

  if (attempt && !same && (session || status !== "camera")) cancel();
  if (!session || (attempt && !same)) return null;

  const pair = <>
    <div className="space-y-1 text-left">
      {!mobile && <h2 className="text-xl">Pair a computer</h2>}
      <p>In Pi on your computer, run <code className="text-primary">/inky</code> and choose <strong>Link a phone</strong> to show the QR code.</p>
      <p className="text-sm text-muted-foreground">Only scan a QR code from your own Pi.</p>
    </div>
    {error && <ErrorAlert message={error} />}
    <Button size="lg" className="w-full" onClick={start}><ScanLine aria-hidden /> Scan QR code</Button>
    <p className="text-left text-sm text-muted-foreground">On iPhone, Safari and the home-screen app need separate pairings.</p>
  </>;
  return (
    <section className={mobile ? `mobile-app ${status === "ready" ? "" : "space-y-6 overflow-y-auto p-5 pt-10"}` : "space-y-3"} aria-label={mobile && status === "ready" ? "Inky" : "Scan a computer"}>
      {status === "ready" && <>
        {!mobile && pair}
        <Devices key={session.view} session={session} choice={choice} setChoice={choose} draft={draft} setDraft={setDraft}
          mobile={mobile} nav={{ screen, open }} actions={actions} pair={pair}
          checkReceipt={receipt ? invitations => {
            setReceipt(undefined);
            if (screen !== "pair") return;
            if (invitations.has(receipt)) open("drawer");
            else setError("Link not confirmed. In Pi, run /inky and choose Link a phone for a new QR code.");
          } : undefined} />
      </>}
      {mobile && status === "camera" && <h2 className="text-2xl">Scan QR code</h2>}
      {status === "camera" && <p role="status" className="text-sm">
        {attempt?.stream ? "Fit the QR code inside the square." : "Waiting for camera access…"}
      </p>}
      <video muted playsInline ref={video} hidden={status !== "camera"} className="mx-auto aspect-square w-full max-w-[40svh] rounded-md bg-background object-cover max-md:max-w-[55svh] max-md:border-2 max-md:border-primary" />
      {status === "checking" && <p role="status">Checking the computer…</p>}
      {typeof status === "object" && <div role="status" className="space-y-2">
        <h2 className="text-2xl">Compare with Pi</h2>
        <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1 border-y py-3 text-left text-sm">
          <dt className="text-muted-foreground">Account</dt>
          <dd className="text-right">@{session.username} (#{session.account})</dd>
          <dt className="text-muted-foreground">Computer</dt>
          <dd className="text-right font-mono text-base">{status.computer}</dd>
          <dt className="text-muted-foreground">Phone</dt>
          <dd className="text-right font-mono text-base">{status.phone}</dd>
          <dt className="text-muted-foreground">Code</dt>
          <dd className="text-right font-mono text-2xl tracking-widest text-primary">{status.digits}</dd>
        </dl>
        {status.approve ? <>
          <p>Link only if the account, devices and digits match.</p>
          <Button size="lg" className="w-full" onClick={status.approve}>Link this computer</Button>
        </> : <p>Wait for Pi to ask you to confirm the link. On your computer, <strong>press the key shown in Pi</strong> (Enter by default).</p>}
      </div>}
      {status !== "ready" && <Button variant="outline" size="lg" className="w-full" onClick={() => cancel()}>{mobile && status === "camera" ? "Back" : "Cancel"}</Button>}
    </section>
  );
}
