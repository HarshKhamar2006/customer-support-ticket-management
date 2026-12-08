# Customer Support and Ticket Management

This project uses React + Vite for the existing user interface and Node.js + Express for the API. Backend data is stored in PostgreSQL using the `pg` connection pool and parameterized SQL. It is designed to run locally on a Windows PC for a B.Tech project.

## Features

- JWT sign-in with bcrypt password hashes and customer, agent, and admin roles.
- PostgreSQL ticket creation, assignment, status tracking, conversation history, feedback, and dashboard analytics.
- Customer notifications when tickets are resolved, with unread/read state stored in PostgreSQL.
- Customer, agent, and admin dashboards with role-scoped access.
- A local rule-based support assistant with predefined FAQs, published help articles, database-backed ticket lookups, guided ticket creation, and human escalation. It requires no external AI service or API key.
- Search across tickets and published help articles.

## Technologies

- React, TypeScript, Vite, Tailwind CSS, React Router, Lucide React, and Recharts.
- Node.js and Express with JavaScript ES modules.
- PostgreSQL accessed through the `pg` package and parameterized SQL.
- JWT authentication, bcrypt password hashing, and PowerShell-friendly local setup scripts.

## Requirements

- Node.js 20+ and npm
- PostgreSQL 14+ for Windows, including PostgreSQL Server and pgAdmin
- Visual Studio Code

## 1. Install and create a local PostgreSQL database

1. Install PostgreSQL for Windows from the [official PostgreSQL download page](https://www.postgresql.org/download/windows/), which links to the EDB installer.
2. Include **PostgreSQL Server** and **pgAdmin 4** in the installation. Keep the default port `5432` and set a password for the `postgres` user. Remember the password.
3. Make sure the PostgreSQL Windows service is running. Use the Windows **Services** app if it needs to be started.
4. Open pgAdmin and connect to the local server. Right-click **Databases > Create > Database** and create a database named `ai_support`.

## 2. Configure environment variables

From the folder containing the root `package.json`, open a VS Code PowerShell terminal and create the backend environment file:

```powershell
if (-not (Test-Path server/.env)) { Copy-Item .env.example server/.env }
notepad server/.env
```

Edit `server/.env` and replace `YOUR_POSTGRES_PASSWORD` in `DATABASE_URL`. For example:

```env
DATABASE_URL="postgresql://postgres:your_password@localhost:5432/ai_support"
JWT_SECRET="paste-a-unique-random-secret-of-at-least-32-characters-here"
```

If the PostgreSQL password contains URL-reserved characters such as `@`, `#`, `/`, or `:`, URL-encode those characters in the connection string. No external API credentials are needed.

## 3. Install dependencies and initialize the schema

Run from the project root in PowerShell:

```powershell
npm.cmd install
npm.cmd run db:test
npm.cmd run db:setup
npm.cmd run db:seed
npm.cmd run dev
```

The setup command applies [`database/schema.sql`](database/schema.sql). The seed command creates the default support categories, an admin, a sample agent, a sample customer, and a demonstration ticket.

The seed command creates `admin@horizonsupport.com`, `agent@local.test`, and `customer@local.test`. It generates a random password for each newly created account and prints those credentials once in the terminal. Existing account passwords are never changed by rerunning the seed. Use `npm.cmd run admin:set-password` to create/update the Horizon admin account and print a new one-time temporary password. Passwords are stored as bcrypt hashes.

Open the frontend at **http://localhost:5173**. The backend runs at **http://localhost:5000**. Check **http://localhost:5000/api/health**; it reports `database: "connected"` only after a successful PostgreSQL query. If PostgreSQL is stopped or credentials are wrong, it returns HTTP 503 with `database: "disconnected"`.

PowerShell may block the `npm.ps1` shim depending on execution policy. The `npm.cmd` commands above avoid changing that policy. In Command Prompt, the equivalent commands are `npm install`, `npm run db:setup`, `npm run db:seed`, and `npm run dev`.

## Existing JSON data migration

The old local data files in `server/data` are retained. After PostgreSQL is installed, the database created, and the schema applied, run:

```powershell
npm.cmd run db:migrate-json
```

This optional importer transfers users, tickets, messages, ticket categories, and knowledge articles in a single database transaction. It is safe to rerun: existing IDs, emails, ticket references, and unique rows are not duplicated. It does not delete or modify the JSON files. Back up `server/data` before importing. After migration, the API reads and writes PostgreSQL only.

For a clean demonstration database, skip the importer and use the seed command instead. Seed records are also safe to create more than once.

## Useful commands

```powershell
npm.cmd run dev            # Start API and Vite together
npm.cmd run build          # Build the existing frontend
npm.cmd run start           # Start the API only
npm.cmd run db:setup        # Create tables and indexes from SQL
npm.cmd run db:test         # Verify credentials and run SELECT 1
npm.cmd run db:seed         # Add repeat-safe demo data
npm.cmd run admin:set-password # Set up/reset the Horizon admin login
npm.cmd run admin:change-password # Hash a password entered through a secure prompt
npm.cmd run db:migrate-json # Import existing JSON records
```

The admin setup command uses `admin@horizonsupport.com`, reuses an existing admin account where possible, and prints a cryptographically generated temporary password once. PostgreSQL stores only its bcrypt hash. Run `npm.cmd run admin:set-password` from the project root to rotate it again.

To choose your own admin password without putting it in source control or a command argument, use this PowerShell prompt:

```powershell
$secure = Read-Host "New admin password (12+ characters)" -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $env:ADMIN_NEW_PASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
  npm.cmd run admin:change-password
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
  Remove-Item Env:ADMIN_NEW_PASSWORD -ErrorAction SilentlyContinue
  $secure.Dispose()
}
```

The command updates only the active `ADMIN` row matching `ADMIN_EMAIL` in `server/.env`; it saves a bcrypt hash and never prints the password.

## Database tables

- `users`: customer, agent, and admin accounts; hashed password, role, active state, and agent skills.
- `tickets`: customer-owned tickets, category, priority, status, optional assigned agent, summary, and feedback.
- `tickets.resolved_at`: timestamp set when a ticket first enters `RESOLVED` or `CLOSED`, used by the seven-day activity chart.
- `messages`: customer and agent replies plus internal notes.
- `ticket_categories`: categories managed by the admin interface.
- `knowledge_articles`: published and draft help articles used by the support assistant.
- `notifications`: user-owned in-app notifications with ticket links, type, read timestamp, and creation timestamp.

The requested foreign keys link tickets to their customer and assigned agent, messages to tickets and sender users, and knowledge articles to categories. Indexes support customer/agent ticket views and ticket conversation ordering.

Running `npm.cmd run db:setup` again safely adds `tickets.resolved_at` to existing installations and backfills already resolved/closed tickets from `updated_at` as the best available historical estimate. New status transitions record the actual resolution time; updating feedback no longer changes that timestamp.

## API and security notes

All SQL values are passed as parameters through `pg`; user text is never concatenated into SQL. JWT authentication and role checks are performed by Express. Customers can query only their own tickets, agents only their assigned tickets, and admins can view and assign all tickets. Internal notes are omitted from customer responses. The health endpoint checks PostgreSQL connectivity.

The current API maintains the existing routes and response contracts used by the frontend. Ticket resolution notifications are stored per user and customers can only list or mark their own notifications as read. File attachments are outside the current database schema scope; the existing project UI does not expose ticket attachment controls. Use sample information for a college demonstration and do not expose the local development server publicly.
# Rule-based support assistant

The support assistant runs entirely in the Express backend with no external AI service or API key. It answers from predefined FAQ rules, searches published knowledge articles in PostgreSQL, and looks up ticket status/history using the signed-in user's authorization scope. Customers can create a ticket through a guided subject-and-description flow or request a human agent. Ticket references and statuses always come from PostgreSQL.

