import Link from "next/link";

export default function LandingPage() {
  return (
    <main>
      <h1>Your Pi sessions, on your phone</h1>
      <p>
        Shellfinch lets you pick up a live Pi session when you leave your desk.
        Follow replies, check tool activity, and answer questions from your
        phone. Pi stays on your computer.
      </p>
      <Link href="/app">Open the app</Link>
    </main>
  );
}
