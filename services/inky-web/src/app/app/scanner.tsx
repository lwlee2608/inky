import { useEffect, useRef, useState } from "react";
import { ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorAlert } from "@/components/error-alert";
import { compare, type Comparison, type Session } from "@/lib/scan";

async function scan(video: HTMLVideoElement, signal: AbortSignal) {
  const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
  const stop = () => stream.getTracks().forEach(track => track.stop());
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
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
    signal.removeEventListener("abort", stop);
    if (video.srcObject === stream) video.srcObject = null;
  }
}

export default function Scanner({ session }: { session: Session }) {
  const video = useRef<HTMLVideoElement>(null);
  const active = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"ready" | "camera" | "checking" | Comparison>("ready");
  const [error, setError] = useState("");
  useEffect(() => () => active.current?.abort(), []);

  function cancel(message = "") {
    active.current?.abort();
    active.current = null;
    setStatus("ready");
    setError(message);
  }

  async function start() {
    cancel();
    active.current = new AbortController();
    const { signal } = active.current;
    setStatus("camera");
    let qr;
    try {
      qr = await scan(video.current!, signal);
    } catch {
      if (!signal.aborted) cancel("Camera unavailable. Allow camera access in site settings, then try again.");
      return;
    }
    if (signal.aborted) return;
    setStatus("checking");
    compare(qr, session, signal, result => {
      if (result) setStatus(result);
      else cancel("Scan ended or could not be verified. Run /inky for a new QR code.");
    });
  }

  return (
    <section className="space-y-3" aria-label="Scan a computer">
      {status === "ready" && <>
        <p>Only scan a QR code from your own Pi. Run <code>/inky</code> on your computer.</p>
        <p className="text-sm text-muted-foreground">On iPhone, Safari and the home-screen app need separate pairings.</p>
        {error && <ErrorAlert message={error} />}
        <Button size="lg" className="w-full" onClick={start}><ScanLine aria-hidden /> Scan QR code</Button>
      </>}
      <video muted playsInline ref={video} hidden={status !== "camera"} className="w-full rounded-md" />
      {status === "checking" && <p role="status">Checking the computer…</p>}
      {typeof status === "object" && <div role="status" className="space-y-2">
        <h2 className="text-2xl">Compare with Pi</h2>
        <p>@{session.username} (#{session.account})</p>
        <p>Computer {status.computer} • Phone {status.phone}</p>
        <p className="font-mono text-3xl tracking-widest text-primary">{status.digits}</p>
        <p>Preview only. No devices linked.</p>
      </div>}
      {status !== "ready" && <Button size="lg" className="w-full" onClick={() => cancel()}>Cancel</Button>}
    </section>
  );
}
