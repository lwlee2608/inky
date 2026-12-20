import type { Metadata } from "next";
import Users from "./users";

export const metadata: Metadata = {
  title: "Admin console",
  robots: { index: false },
};

export default function AdminPage() {
  return (
    <main className="console">
      <a href="/app">Back to the app</a>
      <h1>Registered users</h1>
      <Users />
    </main>
  );
}
