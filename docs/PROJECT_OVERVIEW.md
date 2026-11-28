# CollabText Project Overview

## What this project is

CollabText is an early full-stack prototype for collaborative plain-text
documents. It explores a core challenge behind products such as Google Docs:
how multiple clients can edit the same document and converge on the same text.

It is **not** a Google Docs clone or a production-ready editor. It currently
supports accounts, document sharing, plain-text editing, real-time operation
delivery, and PostgreSQL persistence. Rich text and other advanced editing
features are intentionally deferred until the basic collaboration and recovery
flows are tested end to end.

## How the application fits together

| Part | Technology | Responsibility |
| --- | --- | --- |
| Browser | React, Vite, TypeScript | Sign-in, document list, sharing controls, and plain-text editor |
| Relay | Node.js, Express, WebSocket | Authentication, document permissions, operation persistence, and delivery |
| Document model | TypeScript RGA | Applies inserts and deletes consistently across replicas |
| Database | PostgreSQL | Stores accounts, sessions, documents, memberships, and operations |
| Simulator | TypeScript | Exercises message ordering, duplication, disconnection, and convergence in tests |

### A document edit, step by step

1. A user registers or signs in. Passwords are stored as scrypt hashes. The
   server stores a hash of the opaque session token rather than the token.
2. The user creates a document. The server records the document and grants
   its creator the `owner` role. Owners can invite existing users as `editor`
   or `viewer`.
3. The browser opens a WebSocket connection for the document. The relay checks
   the request origin, session, and membership before allowing access.
4. The browser turns a text-area change into insert/delete operations and
   applies them locally. The relay validates permission and operation shape,
   stores each accepted operation, then broadcasts it to authorized peers.
5. A reconnecting browser receives the stored operation history and rebuilds
   the document. This is a simple recovery path, not a bounded or scalable
   synchronization protocol.

The relay is the authority for access control and persistence. Clients apply
edits optimistically for a responsive typing experience, but offline editing
is not supported.

## The RGA collaboration model

The document is a sequence of inserted elements:

- Each element has a stable ID consisting of a replica ID and counter.
- An insert contains one Unicode code point and the ID of the element it
  follows; a root insert has no parent.
- A delete marks an element as a tombstone instead of removing its structure.
  Later operations can still refer to that stable element.
- Concurrent siblings are sorted deterministically by descending counter,
  then replica ID.
- Duplicate operations are ignored. Deletes received before their insert and
  inserts received before their parent are retained until they can be applied.
- Operation history and version summaries support the simulator's catch-up
  tests.

This design helps replicas converge after receiving the same operations. The
tests cover specific cases; they are not a formal proof of correctness.
Tombstones and full operation history can grow over time, and safe compaction
has not been designed.

## Data model

The PostgreSQL schema contains:

- `users`: account IDs, email addresses, password hashes, and creation time.
- `sessions`: hashed session tokens, owning user IDs, and expiration times.
- `documents`: titles, creators, and timestamps.
- `document_members`: document/user pairs with `owner`, `editor`, or `viewer`
  roles.
- `document_operations`: durable JSON operations keyed by document and
  operation ID.

The local Compose configuration runs PostgreSQL on `127.0.0.1:5432` and uses a
named volume so database files survive stopping the container.

## What is implemented

- RGA text editing, stable element IDs, tombstones, deterministic ordering,
  duplicate handling, and selected out-of-order operation handling.
- A multi-replica in-memory simulator for reordered and duplicated delivery,
  disconnection, reconnection, and convergence tests.
- A React/Vite browser app with account registration/sign-in, document
  creation/listing, plain-text editing, and owner-controlled sharing.
- An HTTP and WebSocket relay with scrypt password hashes, hashed session
  tokens, membership checks, operation persistence, reconnect replay, and
  permission-aware socket handling.
- PostgreSQL schema and a migration command.
- A restrained, straightforward browser UI. The editor remains plain text;
  formatting, synchronized cursors, and collaborative undo are not included.

## What is not implemented

- Rich text, formatting operations, paragraphs, comments, and suggestions.
- Presence, remote cursors, and selection sharing.
- Editing while offline, acknowledgements, bounded catch-up, snapshots, or
  history/tombstone compaction.
- Collaborative undo/redo. Basic browser text-field shortcuts are not a
  substitute for undo semantics across concurrent users.
- Account recovery, rate limiting, production threat review, observability,
  backups, load testing, deployment automation, and production hosting.
- Grapheme-aware editing; each insert currently accepts one Unicode code
  point, not a complete user-perceived character in every language.

## Current verification

The local environment has Docker Desktop 4.100.1 and a running
`postgres:17-alpine` container. The database migration succeeded, all five
expected tables were confirmed, and the relay started after its PostgreSQL
connectivity check. The browser loaded the signed-in document list against
the local app.

Automated tests cover the CRDT, simulator, protocol, editor text-change
mapping, authentication, permissions, WebSocket delivery, and reconnect
behavior. API/WebSocket tests use an in-memory PostgreSQL-compatible test
database, so full browser flows, two-client collaboration, and service-restart
recovery against real PostgreSQL still need dedicated validation.

Useful checks:

```powershell
pnpm test
pnpm typecheck
pnpm build:web
```

## Run locally

Requirements: Node.js 22+, pnpm 12, and Docker Desktop. Create `.env` from the
example and replace its development password with a private local value:

```powershell
Copy-Item .env.example .env
```

Then start PostgreSQL and apply the schema:

```powershell
docker compose up -d postgres
pnpm db:migrate
```

Run the relay and web app in separate terminals:

```powershell
pnpm dev:server
```

```powershell
pnpm dev:web
```

The web app is served at `http://127.0.0.1:5173/`; the relay listens at
`http://127.0.0.1:3000/`. Keep `.env` private; it is ignored by Git. Run
`pnpm install` first if dependencies are not already installed.

## A practical path forward

1. Verify account creation, document editing, and sharing in the browser
   against real PostgreSQL.
2. Test two browser clients editing concurrently, reconnect catch-up, and
   permission changes.
3. Restart the relay and prove persisted documents recover correctly.
4. Define bounded synchronization and safe snapshots/compaction before
   supporting large documents.
5. Add presence or rich text only after defining their collaboration and
   conflict semantics.
6. Threat-model, measure, and add operational safeguards before deployment.

## Interview summary

> CollabText is an early full-stack prototype for collaborative plain-text
> editing. It uses an RGA with stable element IDs and tombstones, plus a
> TypeScript WebSocket relay that checks access, persists operations, and
> delivers them to collaborators. The React app supports accounts, shared
> documents, and editor/viewer roles. Tests cover convergence and reconnect
> cases, while real PostgreSQL setup and migration have also been verified.
> Full browser collaboration and production recovery are still future work;
> this is a focused MVP foundation, not a Google Docs replacement.
