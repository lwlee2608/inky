"use client";

import { useForeground } from "../use-foreground";

type User = {
  username: string;
  createdAt: string;
  lastVisit: string | null;
  activeDays: number;
};

export default function Users() {
  const { data: users, error } = useForeground<User[]>("/api/v1/admin/users", "GET");
  if (error) return <p role="alert">{error} <a href="/admin">Retry</a></p>;
  if (!users) return <p role="status">Checking access…</p>;

  return (
    <>
      <p>Active days count each UTC day the user opened or returned to the app.</p>
      <div className="user-list" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>GitHub username</th>
              <th>Signup (UTC)</th>
              <th>Last visit (UTC)</th>
              <th>Active days</th>
            </tr>
          </thead>
          <tbody>
            {users.map(({ username, createdAt, lastVisit, activeDays }, index) => (
              <tr key={index}>
                <th scope="row">@{username}</th>
                <td><time dateTime={createdAt}>{createdAt.slice(0, 10)}</time></td>
                <td>{lastVisit ? (
                  <time dateTime={lastVisit}>{lastVisit.slice(0, 19).replace("T", " ")}</time>
                ) : "Never"}</td>
                <td>{activeDays}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
