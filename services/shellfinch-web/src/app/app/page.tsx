import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "App",
  robots: { index: false },
};

export default function AppPage() {
  return (
    <main>
      <h1>Shellfinch</h1>
    </main>
  );
}
