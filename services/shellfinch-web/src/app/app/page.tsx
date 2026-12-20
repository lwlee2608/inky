import type { Metadata } from "next";
import Account from "./account";

export const metadata: Metadata = {
  title: "App",
  robots: { index: false },
};

export default function AppPage() {
  return (
    <main>
      <h1>Shellfinch</h1>
      <Account />
    </main>
  );
}
