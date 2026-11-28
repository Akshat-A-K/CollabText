# WebSocket Protocol Test Guide

## Purpose

The WebSocket protocol uses Zod schemas to validate messages at runtime. The
focused tests in [`tests/protocol.test.ts`](../tests/protocol.test.ts) check
that representative client and server messages are accepted or rejected
before the application processes them.

The schemas and ID helpers are in
[`packages/crdt/src/protocol.ts`](../packages/crdt/src/protocol.ts). The
protocol describes operation shape; it does not grant document access.
The relay separately checks the connection origin, session, and document
membership in [`apps/relay/src/server.ts`](../apps/relay/src/server.ts).

## Message shapes

### Client message

A client sends an operation envelope:

```json
{
  "type": "operation",
  "operation": {
    "type": "insert",
    "elementId": { "replicaId": "replica-1", "counter": 1 },
    "parentId": null,
    "value": "A"
  }
}
```

The operation may be an `insert` or a `delete`.

- An element ID has a non-empty replica ID of at most 128 characters and a
  positive integer counter.
- An insert has a nullable parent ID and exactly one Unicode code point as
  its value. A supplementary code point such as `U+1F600` is still one code
  point; a multi-character value such as `AB` is not.
- A delete identifies the element to remove. It may also include a separate
  operation ID.
- The message and operation objects are strict: unexpected fields are
  rejected by the schema.

### Server messages

The server schema accepts three message types:

- `sync`: a replica ID, the recipient's `owner`, `editor`, or `viewer` role,
  and an array of existing operations.
- `operation`: one operation delivered to a connected client.
- `error`: an error code string.

## Operation identity helpers

`operationId()` produces a stable string in the form
`<type>:<replicaId>:<counter>`. Inserts use their element ID. Deletes use
their explicit operation ID when present and otherwise fall back to the
deleted element ID. `operationReplicaId()` follows the same ID selection rule
to return the originating replica.

These helpers identify operations for deduplication and routing; they do not
validate authorization or prove that an operation is trustworthy.

## What the tests cover

The focused protocol suite has three cases:

1. Accept a valid supplementary code point and derive its operation ID and
   replica ID.
2. Reject a zero counter, an insert containing multiple code points, and an
   unpaired UTF-16 surrogate.
3. Accept a valid synchronization message with an owner role and no
   operations.

Run only this suite with:

```powershell
pnpm exec vitest run tests/protocol.test.ts
```

These examples are not exhaustive fuzz or security tests. The schema's strict
object rules reject extra properties, but that behavior is not a separate
assertion in this focused test file. Broader service and WebSocket behavior is
covered by [`tests/server-api.test.ts`](../tests/server-api.test.ts).
