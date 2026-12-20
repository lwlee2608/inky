import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import Users from "./users";

export const metadata: Metadata = {
  title: "Admin console",
  robots: { index: false },
};

export default function AdminPage() {
  return (
    <main className="max-w-5xl space-y-5">
      <Button asChild size="sm" variant="link" className="px-0 has-[>svg]:px-0">
        <a href="/app"><ArrowLeft aria-hidden /> Back to the app</a>
      </Button>
      <h1>Registered users</h1>
      <Users />
    </main>
  );
}
