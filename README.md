# CollabText

CollabText is an early full-stack prototype for collaborative plain-text
documents. It explores how multiple users can edit shared text and converge
on the same result. It is an MVP foundation, not a Google Docs replacement.

## What is included

- A TypeScript RGA document model with stable element IDs and tombstones.
- A React and Vite browser app for accounts, documents, and sharing.
- A Node.js HTTP and WebSocket relay with document access checks.
- PostgreSQL persistence for users, sessions, memberships, and operations.
- Tests for CRDT behavior, message validation, API access, and reconnects.

Rich-text formatting, presence, offline editing, collaborative undo, and
production deployment are not implemented.

## Run locally

Requirements: Node.js 22+, pnpm 12, and Docker Desktop.

From the repository root in PowerShell:

```powershell
Copy-Item .env.example .env
```

Replace the example password in `.env` with a private local value, then run:

```powershell
docker compose up -d postgres
pnpm install
pnpm db:migrate
```

Run the relay and web app in separate terminals:

```powershell
pnpm dev:server
```

```powershell
pnpm dev:web
```

The browser app is available at `http://127.0.0.1:5173/`.

## Checks

```powershell
pnpm test
pnpm typecheck
pnpm build:web
```

## Documentation

- [Project overview](docs/PROJECT_OVERVIEW.md)
- [WebSocket protocol test guide](docs/PROTOCOL_TEST_GUIDE.md)