# CosmixMC Support

A self-hosted support portal for CosmixMC with Minecraft-username accounts, private support tickets, and owner-managed staff roles. It uses Node.js, Express, and a MySQL/MariaDB database (including Pterodactyl database allocations).

## Requirements

- Node.js 20 or newer
- A MySQL/MariaDB database and a database user with permission to create tables

## Configure and run

1. Copy `.env.example` to `.env`.
2. In the Pterodactyl panel, create a database allocation for the server and put its hostname, port, database name, username, and password in `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD`. `DB_HOST` is the database hostname from the panel, not necessarily `127.0.0.1`.
3. Set `SESSION_SECRET` to a long, random secret (for example, generate one with `openssl rand -hex 32`). Keep `.env` private and never commit it.
4. Generate Web Push keys with `npx web-push generate-vapid-keys`. Set the resulting `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in `.env`, and set `VAPID_SUBJECT` to a contact such as `mailto:support@cosmixmc.org`. Keep the private key secret. Device alerts require HTTPS.
5. Install dependencies with `npm install`, then start the app with `npm start`. Set the Pterodactyl startup command to `npm start` and its server port to the configured `PORT`. On a reverse-proxied HTTPS deployment, leave `TRUST_PROXY=true` and `NODE_ENV=production`.

The app creates its support tables and initial `Owner` and `Member` roles at startup. The configured database must already exist; the app does not create the Pterodactyl database allocation itself.

Successful signups, logins, and logouts, ticket creation/replies/status changes, role creation/edits/deletions/assignments, and owner-account changes are written as `[AUDIT]` JSON lines to the server console. Passwords and ticket message contents are never included. Pterodactyl retains these lines according to its server log settings.

Owners can edit or delete custom staff roles in Staff & roles. Edits apply immediately to every account with that role. Deleting a role moves its assigned accounts to the default Member role. The built-in Owner and Member roles are protected.

Signed-in users can choose someone from the ping selector or type `@` in a ticket message to open a menu of eligible users. Customers can ping staff; staff can ping other staff and the non-staff creator of the current ticket, but cannot ping unrelated players. Mentions match usernames without regard to case. The selector refreshes every 15 seconds so role changes update the available recipients. Pings, mentions, new tickets, ticket replies, and status changes create private in-app and device push notifications. Staff are notified about unassigned new tickets and customer replies; assigned staff receive those notifications directly. Customers can close their own tickets, which notifies the assigned staff or all staff if the ticket is unassigned. To receive device alerts while the site is closed, users must click **Enable device alerts** and allow notifications in their browser. The notification bell refreshes every 20 seconds and when the page becomes visible; opening an alert marks it read and opens its ticket.

Ping validation and delivery are isolated in `pings.js`; notification persistence and read-state handling are in `notifications.js`.

## Create or promote an owner

Run this in the server terminal or Pterodactyl console:

```sh
npm run owner:add -- owner@example.com MinecraftName
```

While the app is running in the Pterodactyl console, you can also enter:

```text
owner:add owner@example.com MinecraftName
```

For a new account, the command generates and prints a one-time temporary password. Save it securely and sign in with that email and Minecraft username. To promote an existing account, use the same command with the account email and its Minecraft username; its existing password is retained. To set or reset the password explicitly from a terminal, provide it as the final argument (note that command-line arguments may be recorded in shell history):

```sh
npm run owner:add -- owner@example.com MinecraftName 'a-long-password'
```

Only this command can grant the Owner role. Owners can create, edit, and delete staff roles, choose whether each role can manage tickets, and assign those roles to registered accounts. Deleting a custom role moves its accounts to Member. Account usernames must be valid Minecraft Java-style names (3–16 letters, numbers, or underscores); email addresses are used only for sign-in and account administration.
