# Local Windows and PostgreSQL setup

See the [README setup guide](../README.md#1-install-and-create-a-local-postgresql-database) for the PostgreSQL Windows installer, database creation, `.env` configuration, JSON migration, demo accounts, and exact PowerShell commands.

Quick start after installing PostgreSQL and creating the `ai_support` database:

```powershell
if (-not (Test-Path server/.env)) { Copy-Item .env.example server/.env }
# Open server/.env and add/update DATABASE_URL and JWT_SECRET.
notepad server/.env
npm.cmd install
npm.cmd run db:test
npm.cmd run db:setup
npm.cmd run db:seed
npm.cmd run dev
```

Open http://localhost:5173. Check the API and database connection at http://localhost:5000/api/health.
