# GitHub sign-in and admin user list

**The Job** — Add GitHub sign-in to Shellfinch and a read-only admin console for all registered users.
**The Why** — Admins need to see who returns. A user can come back the next day without another GitHub login.
**The Guardrail** — Only configured admins can read the list. Sign-in grants no device trust or terminal access.
**Done means** — A user can sign in and out. An admin sees one row per account with its GitHub username, signup date, last visit and lifetime active days. A return the next UTC day counts even with the same session.

## Decisions
- **Interview depth** — Key decisions only.
- **Build mode** — Orchestrator. Workers and reviewers: `velocirouter/gpt-6.3-astra`, high effort.
- **Plan location** — Local plan file.
- **Adoption** — Count each UTC day with an authenticated app visit once per GitHub account. Do not count logins as visits.
- **Admins** — The operator configures numeric GitHub IDs on the server. Check every list request on the server and deny access by default. Keep user data out of static pages and caches.
- **Entry** — Keep the landing page public. Open the app leads to the login page when signed out. On success show the account, sign-out action and an admin link for admins only. `agent`
- **Identity** — Any GitHub account can sign in. Register on first success by numeric ID; update renamed users without loss of signup date or activity. Request no repository access. `agent`
- **Sessions** — Use a server-side GitHub OAuth exchange with single-use browser-bound state. Discard GitHub tokens. Use a secure HttpOnly same-site cookie and a 24-hour server session in memory. Sign-out, expiry or restart ends the session. Keep secrets, codes and session credentials out of logs, including debug config. `agent`
- **Visits** — Use server time on authenticated app open or return to foreground. Exclude background requests and console views. Store only last visit and count in SQLite. Concurrent visits must not double count. Never infer visits from account updates. Start at zero with no last visit. `agent`
- **Deployment** — Local only. Document GitHub OAuth setup. Do not deploy.

## Progress
Active: none · 6/6 tasks

### Slice 1 — Sign in with GitHub and sign out
Users can open the app with a GitHub account and end the session.

**Blocked by:** none
- [x] Add GitHub sign-in, registration and session checks to shellfinch-server. Protect secrets in all log modes.
- [x] Add the login page, account view and sign-out action to shellfinch-web.
- [x] Document the OAuth callback through the web proxy. Add a simulated provider and clock for local browser tests only.

**Verify:** In the local sign-in browser check, sign in and reload. Confirm the account persists. Sign out and reopen the app. Expect the login page. Sign in after a username change. Confirm one account with the new name and original signup date.

### Slice 2 — See who registered and who came back
Admins can check adoption across all registered users. Recheck the account on foreground return so a tab reflects sign-out or an account change in another tab (slice 1 review).

**Blocked by:** 1
- [x] Record authenticated app visits in shellfinch-web and shellfinch-server. Preserve existing accounts and their signup dates.
- [x] Restrict the user list to configured admins in shellfinch-server and document local admin setup.
- [x] Add the admin link and read-only console to shellfinch-web. Extend the local browser check to cover visits and admin access.

**Verify:** In the local console browser check, confirm the admin sees both accounts. Two same-day visits count once. A return the next UTC day updates the last visit and count to two. Direct list requests without a session or as a non-admin must fail without user data.

## Demo
Run the automated end-to-end check locally with a temporary database, simulated GitHub accounts and a test clock. Sign in as a regular user on Monday evening and reopen the app on Tuesday morning without a new login. Confirm the user cannot access the console. Sign in as an admin and check that the user has one row, the Monday signup date, a Tuesday last visit and two active days. Sign out and confirm the list is no longer accessible.
