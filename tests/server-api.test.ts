import type { Server } from "node:http";
import { randomUUID } from "node:crypto";
import { newDb } from "pg-mem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { WebSocket } from "ws";
import {
  createApplication,
  type CollabTextApplication,
} from "../apps/relay/src/server.js";
import { migrateDatabase } from "../apps/relay/src/database.js";
import {
  RgaDocument,
  type Operation,
  type VersionSummary,
} from "../packages/crdt/src/index.js";
import { serverMessageSchema } from "../packages/crdt/src/protocol.js";

const webOrigin = "http://127.0.0.1:5173";

type TestServer = {
  pool: Pool;
  application: CollabTextApplication;
  server: Server;
  baseUrl: string;
};

let testServer: TestServer;
let testSockets: WebSocket[] = [];

async function createTestServer(): Promise<TestServer> {
  const memory = newDb();
  const { Pool: MemoryPool } = memory.adapters.createPg();
  const pool = new MemoryPool() as unknown as Pool;
  await migrateDatabase(pool);

  const application = createApplication(pool, webOrigin);
  const server = application.server;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Test server did not bind to a TCP port");
  }

  return {
    pool,
    application,
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
  };
}

async function register(
  baseUrl: string,
  email: string,
): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email,
      password: "correct horse battery staple",
    }),
  });
  expect(response.status).toBe(201);
  const cookie = response.headers.get("set-cookie");
  if (cookie === null) {
    throw new Error("Registration did not issue a session cookie");
  }
  return cookie.split(";", 1)[0] ?? "";
}

function nextMessage(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("message", onMessage);
      reject(new Error("Timed out waiting for a WebSocket message"));
    }, 3000);
    const onMessage = (data: WebSocket.RawData): void => {
      clearTimeout(timer);
      socket.off("message", onMessage);
      resolve(JSON.parse(data.toString()));
    };
    socket.once("message", onMessage);
  });
}

async function connectToDocument(
  baseUrl: string,
  documentId: string,
  cookie: string,
  replicaId = randomUUID(),
  summary: VersionSummary = {},
): Promise<{
  socket: WebSocket;
  replicaId: string;
  summary: VersionSummary;
  operations: Operation[];
}> {
  const url = baseUrl.replace(/^http/, "ws");
  const socket = new WebSocket(
    `${url}/ws?documentId=${encodeURIComponent(documentId)}`,
    { headers: { Cookie: cookie, Origin: webOrigin } },
  );
  testSockets.push(socket);
  const response = nextMessage(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  socket.send(
    JSON.stringify({
      type: "sync",
      replicaId,
      summary,
    }),
  );
  const parsed = serverMessageSchema.safeParse(await response);
  if (!parsed.success || parsed.data.type !== "sync") {
    throw new Error("Expected an initial WebSocket sync message");
  }
  return {
    socket,
    replicaId: parsed.data.replicaId,
    summary: parsed.data.summary,
    operations: parsed.data.operations,
  };
}

describe("document service API", () => {
  beforeEach(async () => {
    testSockets = [];
    testServer = await createTestServer();
  });

  afterEach(async () => {
    testServer.application.closeWebSockets();
    for (const socket of testSockets) {
      if (socket.readyState !== WebSocket.CLOSED) {
        socket.terminate();
      }
    }
    await new Promise<void>((resolve, reject) => {
      testServer.server.close((error) => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
    await testServer.pool.end();
  });

  it("requires authentication and creates a session on registration", async () => {
    const unauthorized = await fetch(`${testServer.baseUrl}/api/documents`);
    expect(unauthorized.status).toBe(401);

    const cookie = await register(testServer.baseUrl, "owner@example.com");
    const currentUser = await fetch(`${testServer.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie },
    });

    expect(currentUser.status).toBe(200);
    expect(currentUser.headers.get("set-cookie")).toBeNull();
  });

  it("normalizes duplicate emails and revokes sessions on logout", async () => {
    const cookie = await register(testServer.baseUrl, "owner@example.com");
    const duplicate = await fetch(
      `${testServer.baseUrl}/api/auth/register`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "OWNER@example.com",
          password: "another correct password",
        }),
      },
    );
    expect(duplicate.status).toBe(409);

    const invalidLogin = await fetch(`${testServer.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "owner@example.com",
        password: "incorrect password",
      }),
    });
    expect(invalidLogin.status).toBe(401);

    const logout = await fetch(`${testServer.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(logout.status).toBe(204);

    const afterLogout = await fetch(`${testServer.baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie },
    });
    expect(afterLogout.status).toBe(401);
  });

  it("shares a document with an existing user and enforces membership", async () => {
    const ownerCookie = await register(
      testServer.baseUrl,
      "owner@example.com",
    );
    const editorCookie = await register(
      testServer.baseUrl,
      "editor@example.com",
    );
    const created = await fetch(`${testServer.baseUrl}/api/documents`, {
      method: "POST",
      headers: {
        Cookie: ownerCookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Design notes" }),
    });
    expect(created.status).toBe(201);
    const createdBody = (await created.json()) as {
      document: { id: string };
    };

    const share = await fetch(
      `${testServer.baseUrl}/api/documents/${createdBody.document.id}/share`,
      {
        method: "POST",
        headers: {
          Cookie: ownerCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "editor@example.com", role: "editor" }),
      },
    );
    expect(share.status).toBe(204);

    const editorAccess = await fetch(
      `${testServer.baseUrl}/api/documents/${createdBody.document.id}`,
      { headers: { Cookie: editorCookie } },
    );
    expect(editorAccess.status).toBe(200);
    await expect(editorAccess.json()).resolves.toMatchObject({
      document: { title: "Design notes", role: "editor" },
    });

    const privateDocument = await fetch(
      `${testServer.baseUrl}/api/documents/${createdBody.document.id}`,
      { headers: { Cookie: await register(testServer.baseUrl, "third@example.com") } },
    );
    expect(privateDocument.status).toBe(404);
  });

  it("relays concurrent edits between three connected clients", async () => {
    const ownerCookie = await register(testServer.baseUrl, "owner@example.com");
    const firstCookie = await register(testServer.baseUrl, "first@example.com");
    const secondCookie = await register(testServer.baseUrl, "second@example.com");
    const created = await fetch(`${testServer.baseUrl}/api/documents`, {
      method: "POST",
      headers: {
        Cookie: ownerCookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Three clients" }),
    });
    const createdBody = (await created.json()) as {
      document: { id: string };
    };

    for (const email of ["first@example.com", "second@example.com"]) {
      const response = await fetch(
        `${testServer.baseUrl}/api/documents/${createdBody.document.id}/share`,
        {
          method: "POST",
          headers: {
            Cookie: ownerCookie,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ email, role: "editor" }),
        },
      );
      expect(response.status).toBe(204);
    }

    const owner = await connectToDocument(
      testServer.baseUrl,
      createdBody.document.id,
      ownerCookie,
    );
    const first = await connectToDocument(
      testServer.baseUrl,
      createdBody.document.id,
      firstCookie,
    );
    const second = await connectToDocument(
      testServer.baseUrl,
      createdBody.document.id,
      secondCookie,
    );
    const base: Operation = {
      type: "insert",
      elementId: { replicaId: owner.replicaId, counter: 1 },
      parentId: null,
      value: "A",
    };
    const firstInsert: Operation = {
      type: "insert",
      elementId: { replicaId: first.replicaId, counter: 1 },
      parentId: null,
      value: "B",
    };
    const secondInsert: Operation = {
      type: "insert",
      elementId: { replicaId: second.replicaId, counter: 1 },
      parentId: null,
      value: "C",
    };

    const firstGetsBase = nextMessage(first.socket);
    const secondGetsBase = nextMessage(second.socket);
    owner.socket.send(JSON.stringify({ type: "operation", operation: base }));
    await Promise.all([firstGetsBase, secondGetsBase]);

    const ownerGetsFirst = nextMessage(owner.socket);
    const secondGetsFirst = nextMessage(second.socket);
    first.socket.send(
      JSON.stringify({ type: "operation", operation: firstInsert }),
    );
    await Promise.all([ownerGetsFirst, secondGetsFirst]);

    const ownerGetsSecond = nextMessage(owner.socket);
    const firstGetsSecond = nextMessage(first.socket);
    second.socket.send(
      JSON.stringify({ type: "operation", operation: secondInsert }),
    );
    await Promise.all([ownerGetsSecond, firstGetsSecond]);

    const operationLogs = [
      [base, firstInsert, secondInsert],
      [base, secondInsert, firstInsert],
      [base, firstInsert, secondInsert],
    ];
    const texts = operationLogs.map((operations, index) => {
      const replicaId = [owner.replicaId, first.replicaId, second.replicaId][
        index
      ];
      if (replicaId === undefined) {
        throw new Error("Missing replica ID");
      }
      const document = new RgaDocument(replicaId);
      for (const operation of operations) {
        document.apply(operation);
      }
      return document.toString();
    });
    expect(texts[0]).toBe(texts[1]);
    expect(texts[1]).toBe(texts[2]);
  });

  it("relays authorized edits and syncs missed operations after reconnect", async () => {
    const ownerCookie = await register(
      testServer.baseUrl,
      "owner@example.com",
    );
    const editorCookie = await register(
      testServer.baseUrl,
      "editor@example.com",
    );
    const viewerCookie = await register(
      testServer.baseUrl,
      "viewer@example.com",
    );
    const created = await fetch(`${testServer.baseUrl}/api/documents`, {
      method: "POST",
      headers: {
        Cookie: ownerCookie,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ title: "Live document" }),
    });
    const createdBody = (await created.json()) as {
      document: { id: string };
    };
    await fetch(
      `${testServer.baseUrl}/api/documents/${createdBody.document.id}/share`,
      {
        method: "POST",
        headers: {
          Cookie: ownerCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "editor@example.com", role: "editor" }),
      },
    );
    await fetch(
      `${testServer.baseUrl}/api/documents/${createdBody.document.id}/share`,
      {
        method: "POST",
        headers: {
          Cookie: ownerCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "viewer@example.com", role: "viewer" }),
      },
    );

    const owner = await connectToDocument(
      testServer.baseUrl,
      createdBody.document.id,
      ownerCookie,
    );
    const editorReplicaId = randomUUID();
    const editor = await connectToDocument(
      testServer.baseUrl,
      createdBody.document.id,
      editorCookie,
      editorReplicaId,
    );
    const firstOperation: Operation = {
      type: "insert",
      elementId: { replicaId: owner.replicaId, counter: 1 },
      parentId: null,
      value: "H",
    };
    const receivedFirst = nextMessage(editor.socket);
    owner.socket.send(
      JSON.stringify({ type: "operation", operation: firstOperation }),
    );
    expect(await receivedFirst).toMatchObject({
      type: "operation",
      operation: firstOperation,
    });

    await new Promise<void>((resolve) => {
      editor.socket.once("close", () => resolve());
      editor.socket.close();
    });
    const secondOperation: Operation = {
      type: "insert",
      elementId: { replicaId: owner.replicaId, counter: 2 },
      parentId: firstOperation.elementId,
      value: "i",
    };
    owner.socket.send(
      JSON.stringify({ type: "operation", operation: secondOperation }),
    );
    await expect
      .poll(async () => {
        const result = await testServer.pool.query(
          "SELECT operation_id FROM document_operations WHERE document_id = $1",
          [createdBody.document.id],
        );
        return result.rowCount;
      })
      .toBe(2);

    const reconnectingEditor = await connectToDocument(
      testServer.baseUrl,
      createdBody.document.id,
      editorCookie,
      editorReplicaId,
      {
        [owner.replicaId]: { contiguousPrefix: 1, additional: [] },
        [editorReplicaId]: { contiguousPrefix: 0, additional: [2] },
      },
    );
    expect(reconnectingEditor.operations).toEqual([secondOperation]);
    expect(reconnectingEditor.summary).toEqual({
      [owner.replicaId]: { contiguousPrefix: 2, additional: [] },
    });
    const offlineOperation: Operation = {
      type: "insert",
      elementId: { replicaId: editorReplicaId, counter: 2 },
      parentId: firstOperation.elementId,
      value: "!",
    };
    const receivedOfflineEdit = nextMessage(owner.socket);
    reconnectingEditor.socket.send(
      JSON.stringify({ type: "operation", operation: offlineOperation }),
    );
    expect(await receivedOfflineEdit).toMatchObject({
      type: "operation",
      operation: offlineOperation,
    });

    const editorClose = new Promise<number>((resolve) => {
      reconnectingEditor.socket.once("close", (code) => resolve(code));
    });
    const downgrade = await fetch(
      `${testServer.baseUrl}/api/documents/${createdBody.document.id}/share`,
      {
        method: "POST",
        headers: {
          Cookie: ownerCookie,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email: "editor@example.com", role: "viewer" }),
      },
    );
    expect(downgrade.status).toBe(204);
    await expect(editorClose).resolves.toBe(1008);

    const viewer = await connectToDocument(
      testServer.baseUrl,
      createdBody.document.id,
      viewerCookie,
    );
    const viewerClose = new Promise<number>((resolve) => {
      viewer.socket.once("close", (code) => resolve(code));
    });
    viewer.socket.send(
      JSON.stringify({
        type: "operation",
        operation: {
          type: "insert",
          elementId: { replicaId: viewer.replicaId, counter: 1 },
          parentId: null,
          value: "!",
        },
      }),
    );
    await expect(viewerClose).resolves.toBe(1008);

    const ownerClose = new Promise<number>((resolve) => {
      owner.socket.once("close", (code) => resolve(code));
    });
    const logout = await fetch(`${testServer.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: ownerCookie },
    });
    expect(logout.status).toBe(204);
    await expect(ownerClose).resolves.toBe(1008);
  });
});
