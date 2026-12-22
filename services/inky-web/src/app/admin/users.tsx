"use client";

import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { ErrorAlert } from "@/components/error-alert";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Mascot } from "../mascots";
import { useForeground } from "../use-foreground";

type User = {
  username: string;
  createdAt: string;
  lastVisit: string | null;
  activeDays: number;
};

const columns = [
  ["username", "GitHub user"], ["createdAt", "Signup (UTC)"],
  ["lastVisit", "Last visit (UTC)"], ["activeDays", "Active days"],
] as const;
const pageSize = 8;

export default function Users() {
  const { data: users, error, asOf, viewID } = useForeground<User[]>("/api/v1/admin/users", "GET");
  if (error) return <ErrorAlert message={error} retry="/admin" />;
  return (
    <>
      {users && asOf ? <Metrics users={users} today={asOf.slice(0, 10)} /> : <p role="status">Checking access…</p>}
      {(users || viewID) && <Directory key={viewID} users={users} />}
    </>
  );
}

function Metrics({ users, today }: { users: User[]; today: string }) {
  const metrics = [
    ["Registered", users.length, "All accounts"],
    ["Active today", users.filter(user => user.lastVisit?.startsWith(today)).length, "Since 00:00 UTC"],
    ["Returned", users.filter(user => user.activeDays > 1).length, "2+ active days"],
  ];

  return (
    <dl className="arcade-panel grid grid-cols-3 divide-x py-6">
      {metrics.map(([label, count, hint]) => (
        <div key={label} className="activity-metric px-2 text-center sm:px-6 sm:text-left">
          <dt className="text-[11px] font-semibold md:text-sm">{label}</dt>
          <dd className="my-1 font-display text-[34px] leading-[1.05] font-semibold tracking-[-0.035em] md:text-5xl">
            {count}
            <Mascot size={50} />
          </dd>
          <dd className="text-[11px] text-muted-foreground md:text-xs">{hint}</dd>
        </div>
      ))}
    </dl>
  );
}

function Directory({ users }: { users?: User[] }) {
  const panel = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [requestedPage, setPage] = useState(0);
  const [sort, setSort] = useState<keyof User>("lastVisit");
  const [desc, setDesc] = useState(true);
  if (!users) return null;

  const term = query.trim().toLowerCase().replace(/^@/, "");
  const matches = users.filter(user => {
    if (!user.username.toLowerCase().includes(term)) return false;
    if (filter === "returned") return user.activeDays > 1;
    if (filter === "once") return user.activeDays === 1;
    if (filter === "never") return user.activeDays === 0;
    return true;
  }).sort((a, b) => {
    const left = a[sort], right = b[sort];
    if (left === right) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    const order = sort === "username" ? a.username.localeCompare(b.username)
      : sort === "activeDays" ? a.activeDays - b.activeDays
      : Date.parse(String(left)) - Date.parse(String(right));
    return desc ? -order : order;
  });
  function changeSort(key: keyof User) {
    setSort(key);
    setDesc(sort === key ? !desc : key !== "username");
    setPage(0);
  }
  function changePage(next: number) {
    setPage(next);
    const target = panel.current;
    if (target && target.getBoundingClientRect().top < 0) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    }
  }
  const page = Math.min(requestedPage, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  if (page !== requestedPage) setPage(page);
  const start = page * pageSize;
  const rows = matches.slice(start, start + pageSize);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto w-full text-[26px] sm:w-auto">Registered users</h2>
        <label className="relative min-w-0 flex-1 sm:max-w-64">
          <Search className="absolute top-3 left-3 size-4 text-muted-foreground" aria-hidden />
          <input type="search" aria-label="Search GitHub users" placeholder="Search users" value={query}
            className="h-10 w-full rounded-md border bg-card pr-2 pl-9 text-sm placeholder:text-muted-foreground"
            onChange={event => { setQuery(event.target.value); setPage(0); }} />
        </label>
        <select className="h-10 rounded-md border bg-card px-2 text-sm" aria-label="Filter by activity" value={filter}
          onChange={event => { setFilter(event.target.value); setPage(0); }}>
          <option value="all">All users</option>
          <option value="returned">Returned</option>
          <option value="once">One day</option>
          <option value="never">Never visited</option>
        </select>
      </div>
      <div ref={panel} tabIndex={-1} className="arcade-panel overflow-hidden">
        <div className="flex items-center gap-2 border-b px-4 text-sm md:hidden">
          <label htmlFor="sort" className="text-muted-foreground">Sort by</label>
          <select id="sort" className="h-11 min-w-0 flex-1" value={sort}
            onChange={event => changeSort(event.target.value as keyof User)}>
            {columns.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
          <Button size="icon-lg" variant="ghost" aria-label={desc ? "Sort ascending" : "Sort descending"}
            onClick={() => changeSort(sort)}>{desc ? <ArrowDown /> : <ArrowUp />}</Button>
        </div>
        <Table aria-label="Registered users" className="tabular-nums max-md:block [&_th]:px-4 [&_td]:px-4">
          <TableHeader className="bg-muted max-md:sr-only">
            <TableRow>
              {columns.map(([key, label]) => {
                const Icon = sort !== key ? ArrowUpDown : desc ? ArrowDown : ArrowUp;
                return (
                  <TableHead key={key} aria-sort={sort === key ? (desc ? "descending" : "ascending") : "none"}>
                    <span className="md:hidden">{label}</span>
                    <button className="hidden h-11 items-center gap-2 text-[13px] text-muted-foreground hover:text-foreground md:flex"
                      onClick={() => changeSort(key)}>
                      {label}<Icon className={sort === key ? "size-3.5 text-primary" : "size-3 opacity-60"} aria-hidden />
                    </button>
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody className="max-md:block max-md:[&_td]:flex max-md:[&_td]:justify-between max-md:[&_td:not(:last-child)]:text-xs max-md:[&_td]:before:text-muted-foreground max-md:[&_td]:before:content-[attr(data-label)]">
            {rows.map((user, index) => (
              <TableRow key={index} className="max-md:grid max-md:gap-y-1 max-md:py-4.5 max-md:[&_td]:py-0">
                <TableHead scope="row" className="h-[54px] font-semibold max-md:h-auto max-md:pb-2 max-md:whitespace-normal">
                  <span data-initials={user.username.slice(0, 2).toUpperCase()} aria-hidden
                    className="mr-3 inline-grid size-7 place-items-center rounded-[2px] bg-muted font-display text-[15px] text-primary before:content-[attr(data-initials)]" />
                  @{user.username}
                </TableHead>
                <TableCell data-label="Signup (UTC)" className="text-muted-foreground">
                  <time dateTime={user.createdAt}>{user.createdAt.slice(0, 10)}</time>
                </TableCell>
                <TableCell data-label="Last visit (UTC)">
                  {user.lastVisit ? (
                    <time dateTime={user.lastVisit}>{user.lastVisit.slice(0, 19).replace("T", " ")}</time>
                  ) : "Never"}
                </TableCell>
                <TableCell data-label="Active days" className="font-display text-[15px] font-semibold before:font-sans before:text-xs before:font-normal md:text-xl">{user.activeDays}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {rows.length === 0 ? (
          <div className="py-10 text-center text-sm">
            {users.length ? <>No matching users. <Button variant="link" onClick={() => { setQuery(""); setFilter("all"); }}>Clear filters</Button></> : "No registered users yet."}
          </div>
        ) : (
          <div className="flex items-center gap-2 border-t px-4 py-2">
            <span role="status" className="mr-auto text-sm text-muted-foreground">{start + 1}–{start + rows.length} of {matches.length} users</span>
            <Button size="icon-lg" variant="outline" aria-label="Previous page" disabled={!page} onClick={() => changePage(page - 1)}><ChevronLeft /></Button>
            <Button size="icon-lg" variant="outline" aria-label="Next page" disabled={start + pageSize >= matches.length} onClick={() => changePage(page + 1)}><ChevronRight /></Button>
          </div>
        )}
      </div>
      <p className="text-sm text-muted-foreground">Each UTC day with an app visit counts once per account.</p>
    </section>
  );
}
