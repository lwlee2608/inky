"use client";

import { ErrorAlert } from "@/components/error-alert";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useForeground } from "../use-foreground";

type User = {
  username: string;
  createdAt: string;
  lastVisit: string | null;
  activeDays: number;
};

export default function Users() {
  const { data: users, error } = useForeground<User[]>("/api/v1/admin/users", "GET");
  if (error) return <ErrorAlert message={error} retry="/admin" />;
  if (!users) return <p role="status">Checking access…</p>;

  return (
    <>
      <p className="text-sm text-muted-foreground">
        Active days count each UTC day the user opened or returned to the app.
      </p>
      <div className="rounded-xl border bg-card p-2">
        <Table className="tabular-nums" aria-label="Registered users">
          <TableHeader className="bg-muted">
            <TableRow>
              <TableHead>GitHub username</TableHead>
              <TableHead>Signup (UTC)</TableHead>
              <TableHead>Last visit (UTC)</TableHead>
              <TableHead className="text-right">Active days</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map(({ username, createdAt, lastVisit, activeDays }, index) => (
              <TableRow key={index}>
                <TableHead scope="row">@{username}</TableHead>
                <TableCell><time dateTime={createdAt}>{createdAt.slice(0, 10)}</time></TableCell>
                <TableCell>{lastVisit ? (
                  <time dateTime={lastVisit}>{lastVisit.slice(0, 19).replace("T", " ")}</time>
                ) : "Never"}</TableCell>
                <TableCell className="text-right">{activeDays}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </>
  );
}
