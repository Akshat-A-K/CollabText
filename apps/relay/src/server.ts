import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import express, {
  type ErrorRequestHandler,
  type RequestHandler,
  type Response,
} from "express";
import { Pool } from "pg";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { RgaDocument } from "../../../packages/crdt/src/index.js";
import {
  clientMessageSchema,
  operationSchema,
  operationId,
  operationReplicaId,
} from "../../../packages/crdt/src/protocol.js";
import { hashPassword, verifyPassword } from "./password.js";

const sessionCookie = "collab_session";
const sessionLifetimeMs = 1000 * 60 * 60 * 24 * 7;
const uuidSchema = z.string().uuid();
const emailSchema = z.string().trim().email().max(254);
const passwordSchema = z.string().min(12).max(128);
const registerSchema = z
  .object({ email: emailSchema, password: passwordSchema })
  .strict();
const loginSchema = z
  .object({ email: emailSchema, password: z.string().min(1).max(128) })
  .strict();
const createDocumentSchema = z
  .object({ title: z.string().trim().min(1).max(120) })
  .strict();
const shareSchema = z
  .object({
    email: emailSchema,
    role: z.enum(["editor", "viewer"]),
  })
  .strict();

type User = {
  id: string;
  email: string;
};

type Membership = {
  role: "owner" | "editor" | "viewer";
};

type Session = {
  user: User;
  expiresAt: Date;
};

type ErrorResponse = {
  error: string;
};

type Peer = {
  socket: WebSocket;
  replicaId: string;
  userId: string;
  sessionTokenHash: string;
  canEdit: boolean;
  syncing: boolean;
  ready: boolean;
  pending: string[];
  expirationTimer: NodeJS.Timeout;
};

class HttpError extends Error {
  public constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
  }
}

function parseBody<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new HttpError(400, "invalid_request");
  }
  return result.data;
}

function normalizedEmail(email: string): string {
  return email.toLowerCase();
}

function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function getCookieValue(request: IncomingMessage, name: string): string | null {
  const cookieHeader = request.headers.cookie;
  if (cookieHeader === undefined) {
    return null;
  }

  for (const part of cookieHeader.split(";")) {
    const [key, ...valueParts] = part.trim().split("=");
    if (key === name) {
      return valueParts.join("=");
    }
  }
  return null;
}

function setSessionCookie(response: Response, token: string): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `${sessionCookie}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionLifetimeMs / 1000}${secure}`,
  );
}

function clearSessionCookie(response: Response): void {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader(
    "Set-Cookie",
    `${sessionCookie}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`,
  );
}

async function findSessionForToken(
  pool: Pool,
  token: string | null,
): Promise<Session | null> {
  if (token === null) {
    return null;
  }

  const result = await pool.query<User & { expires_at: Date }>(
    `SELECT users.id, users.email, sessions.expires_at
     FROM sessions
     JOIN users ON users.id = sessions.user_id
     WHERE sessions.token_hash = $1 AND sessions.expires_at > now()`,
    [hashSessionToken(token)],
  );
  const row = result.rows[0];
  return row === undefined
    ? null
    : {
        user: { id: row.id, email: row.email },
        expiresAt: row.expires_at,
      };
}

function createAuthenticationMiddleware(pool: Pool): RequestHandler {
  return async (request, response, next) => {
    const session = await findSessionForToken(
      pool,
      getCookieValue(request, sessionCookie),
    );
    if (session === null) {
      next(new HttpError(401, "authentication_required"));
      return;
    }

    response.locals.user = session.user;
    next();
  };
}

function authenticatedUser(response: Response): User {
  const user = response.locals.user as User | undefined;
  if (user === undefined) {
    throw new HttpError(401, "authentication_required");
  }
  return user;
}

async function createSession(
  pool: Pick<Pool, "query">,
  userId: string,
): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, $3)`,
    [hashSessionToken(token), userId, new Date(Date.now() + sessionLifetimeMs)],
  );
  return token;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

function documentPeers(
  rooms: Map<string, Set<Peer>>,
  documentId: string,
): Set<Peer> {
  let peers = rooms.get(documentId);
  if (peers === undefined) {
    peers = new Set();
    rooms.set(documentId, peers);
  }
  return peers;
}

function sendSocketError(socket: WebSocket, code: string): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "error", code }));
  }
}

function rejectUpgrade(
  socket: import("node:stream").Duplex,
  status: 401 | 403 | 404,
): void {
  const message =
    status === 401
      ? "Unauthorized"
      : status === 404
        ? "Not Found"
        : "Forbidden";
  socket.write(
    `HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
  );
  socket.destroy();
}

export type CollabTextApplication = {
  server: ReturnType<typeof createServer>;
  closeWebSockets: () => void;
};

export function createApplication(
  pool: Pool,
  webOrigin: string,
): CollabTextApplication {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "64kb" }));

  const authenticate = createAuthenticationMiddleware(pool);
  const rooms = new Map<string, Set<Peer>>();

  app.post("/api/auth/register", async (request, response) => {
    const input = parseBody(registerSchema, request.body);
    const userId = randomUUID();
    const passwordHash = await hashPassword(input.password);
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO users (id, email, password_hash) VALUES ($1, $2, $3)",
        [userId, normalizedEmail(input.email), passwordHash],
      );
      const token = await createSession(client, userId);
      await client.query("COMMIT");
      setSessionCookie(response, token);
      response.status(201).json({
        user: { id: userId, email: normalizedEmail(input.email) },
      });
    } catch (error) {
      await client.query("ROLLBACK");
      if (isUniqueViolation(error)) {
        throw new HttpError(409, "email_already_registered");
      }
      throw error;
    } finally {
      client.release();
    }
  });

  app.post("/api/auth/login", async (request, response) => {
    const input = parseBody(loginSchema, request.body);
    const result = await pool.query<User & { password_hash: string }>(
      "SELECT id, email, password_hash FROM users WHERE email = $1",
      [normalizedEmail(input.email)],
    );
    const user = result.rows[0];
    if (
      user === undefined ||
      !(await verifyPassword(input.password, user.password_hash))
    ) {
      throw new HttpError(401, "invalid_credentials");
    }

    const token = await createSession(pool, user.id);
    setSessionCookie(response, token);
    response.json({ user: { id: user.id, email: user.email } });
  });

  app.post("/api/auth/logout", authenticate, async (request, response) => {
    const token = getCookieValue(request, sessionCookie);
    if (token !== null) {
      const tokenHash = hashSessionToken(token);
      await pool.query("DELETE FROM sessions WHERE token_hash = $1", [
        tokenHash,
      ]);
      for (const peers of rooms.values()) {
        for (const peer of peers) {
          if (peer.sessionTokenHash === tokenHash) {
            peer.socket.close(1008, "Session ended");
          }
        }
      }
    }
    clearSessionCookie(response);
    response.status(204).end();
  });

  app.get("/api/auth/me", authenticate, (request, response) => {
    response.json({ user: authenticatedUser(response) });
  });

  app.get("/api/documents", authenticate, async (request, response) => {
    const user = authenticatedUser(response);
    const result = await pool.query(
      `SELECT documents.id, documents.title, document_members.role,
              documents.updated_at
       FROM documents
       JOIN document_members
         ON document_members.document_id = documents.id
       WHERE document_members.user_id = $1
       ORDER BY documents.updated_at DESC`,
      [user.id],
    );
    response.json({ documents: result.rows });
  });

  app.post("/api/documents", authenticate, async (request, response) => {
    const input = parseBody(createDocumentSchema, request.body);
    const user = authenticatedUser(response);
    const documentId = randomUUID();
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query(
        "INSERT INTO documents (id, title, created_by) VALUES ($1, $2, $3)",
        [documentId, input.title, user.id],
      );
      await client.query(
        `INSERT INTO document_members (document_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [documentId, user.id],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    response.status(201).json({
      document: {
        id: documentId,
        title: input.title,
        role: "owner",
      },
    });
  });

  app.get(
    "/api/documents/:documentId",
    authenticate,
    async (request, response) => {
      const parsedId = uuidSchema.safeParse(request.params.documentId);
      if (!parsedId.success) {
        throw new HttpError(404, "document_not_found");
      }
      const user = authenticatedUser(response);
      const result = await pool.query(
        `SELECT documents.id, documents.title, document_members.role,
                documents.updated_at
         FROM documents
         JOIN document_members
           ON document_members.document_id = documents.id
         WHERE documents.id = $1 AND document_members.user_id = $2`,
        [parsedId.data, user.id],
      );
      const document = result.rows[0];
      if (document === undefined) {
        throw new HttpError(404, "document_not_found");
      }
      response.json({ document });
    },
  );

  app.post(
    "/api/documents/:documentId/share",
    authenticate,
    async (request, response) => {
      const parsedId = uuidSchema.safeParse(request.params.documentId);
      if (!parsedId.success) {
        throw new HttpError(404, "document_not_found");
      }
      const input = parseBody(shareSchema, request.body);
      const owner = authenticatedUser(response);
      const ownerResult = await pool.query<Membership>(
        `SELECT role FROM document_members
         WHERE document_id = $1 AND user_id = $2`,
        [parsedId.data, owner.id],
      );
      if (ownerResult.rows[0]?.role !== "owner") {
        throw new HttpError(404, "document_not_found");
      }

      const targetResult = await pool.query<{ id: string }>(
        "SELECT id FROM users WHERE email = $1",
        [normalizedEmail(input.email)],
      );
      const target = targetResult.rows[0];
      if (target === undefined) {
        throw new HttpError(404, "user_not_found");
      }
      if (target.id === owner.id) {
        throw new HttpError(400, "cannot_change_owner_role");
      }

      const membershipChange = await pool.query(
        `INSERT INTO document_members (document_id, user_id, role)
         VALUES ($1, $2, $3)
         ON CONFLICT (document_id, user_id)
         DO UPDATE SET role = EXCLUDED.role
         WHERE document_members.role <> 'owner'
           AND document_members.role <> EXCLUDED.role
         RETURNING user_id`,
        [parsedId.data, target.id, input.role],
      );
      if (membershipChange.rowCount !== 0) {
        for (const peer of rooms.get(parsedId.data) ?? []) {
          if (peer.userId === target.id) {
            peer.socket.close(1008, "Document permissions changed");
          }
        }
      }
      response.status(204).end();
    },
  );

  const errorHandler: ErrorRequestHandler<unknown, ErrorResponse> = (
    error,
    request,
    response,
    next,
  ) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    if (error instanceof HttpError) {
      response.status(error.status).json({ error: error.code });
      return;
    }
    console.error("Request failed", error);
    response.status(500).json({ error: "internal_server_error" });
  };
  app.use(errorHandler);

  const server = createServer(app);
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
  });

  server.on("upgrade", (request, socket, head) => {
    void (async () => {
      const origin = request.headers.origin;
      if (origin !== webOrigin) {
        rejectUpgrade(socket, 403);
        return;
      }

      const url = new URL(request.url ?? "/", webOrigin);
      if (url.pathname !== "/ws") {
        rejectUpgrade(socket, 404);
        return;
      }
      const parsedDocumentId = uuidSchema.safeParse(
        url.searchParams.get("documentId"),
      );
      if (!parsedDocumentId.success) {
        rejectUpgrade(socket, 404);
        return;
      }
      const token = getCookieValue(request, sessionCookie);
      const session = await findSessionForToken(pool, token);
      if (session === null || token === null) {
        rejectUpgrade(socket, 401);
        return;
      }
      const user = session.user;
      const membershipResult = await pool.query<Membership>(
        `SELECT role FROM document_members
         WHERE document_id = $1 AND user_id = $2`,
        [parsedDocumentId.data, user.id],
      );
      const membership = membershipResult.rows[0];
      if (membership === undefined) {
        rejectUpgrade(socket, 403);
        return;
      }

      webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
        const documentId = parsedDocumentId.data;
        const peer: Peer = {
          socket: webSocket,
          replicaId: "",
          userId: user.id,
          sessionTokenHash: hashSessionToken(token),
          canEdit: membership.role !== "viewer",
          syncing: false,
          ready: false,
          pending: [],
          expirationTimer: setTimeout(
            () => webSocket.close(1008, "Session expired"),
            Math.max(0, session.expiresAt.getTime() - Date.now()),
          ),
        };
        const peers = documentPeers(rooms, documentId);
        peers.add(peer);

        webSocket.on("message", (data, isBinary) => {
          if (isBinary) {
            webSocket.close(1003, "Text messages only");
            return;
          }
          let body: unknown;
          try {
            body = JSON.parse(data.toString());
          } catch {
            webSocket.close(1007, "Invalid JSON");
            return;
          }
          const parsed = clientMessageSchema.safeParse(body);
          if (!parsed.success) {
            webSocket.close(1008, "Invalid operation");
            return;
          }
          if (parsed.data.type === "sync") {
            const syncRequest = parsed.data;
            if (peer.syncing || peer.ready) {
              webSocket.close(1008, "Synchronization already started");
              return;
            }
            peer.replicaId = syncRequest.replicaId;
            peer.syncing = true;
            void (async () => {
              const result = await pool.query<{ operation: unknown }>(
                `SELECT operation FROM document_operations
                 WHERE document_id = $1
                 ORDER BY created_at, operation_id`,
                [documentId],
              );
              const operations = result.rows.map((row) =>
                operationSchema.parse(row.operation),
              );
              const document = new RgaDocument(peer.replicaId);
              for (const operation of operations) {
                document.apply(operation);
              }
              if (webSocket.readyState !== WebSocket.OPEN) {
                return;
              }
              webSocket.send(
                JSON.stringify({
                  type: "sync",
                  replicaId: peer.replicaId,
                  role: membership.role,
                  summary: document.getVersionSummary(),
                  operations: document.getMissingOperations(syncRequest.summary),
                }),
              );
              peer.ready = true;
              peer.syncing = false;
              for (const pendingMessage of peer.pending) {
                webSocket.send(pendingMessage);
              }
              peer.pending.length = 0;
            })().catch((error: unknown) => {
              console.error("Failed to synchronize document", error);
              webSocket.close(1011, "Synchronization failed");
            });
            return;
          }
          const operationMessage = parsed.data;
          if (operationMessage.type !== "operation") {
            webSocket.close(1008, "Invalid operation");
            return;
          }
          if (!peer.ready) {
            webSocket.close(1008, "Synchronize before sending operations");
            return;
          }
          if (
            !peer.canEdit ||
            operationReplicaId(operationMessage.operation) !== peer.replicaId
          ) {
            webSocket.close(1008, "Operation not permitted");
            return;
          }

          void (async () => {
            const key = operationId(operationMessage.operation);
            const inserted = await pool.query(
              `INSERT INTO document_operations
                 (document_id, operation_id, operation)
               VALUES ($1, $2, $3)
               ON CONFLICT (document_id, operation_id) DO NOTHING
               RETURNING operation_id`,
              [documentId, key, operationMessage.operation],
            );
            if (inserted.rowCount === 0) {
              return;
            }
            await pool.query(
              "UPDATE documents SET updated_at = now() WHERE id = $1",
              [documentId],
            );

            const message = JSON.stringify({
              type: "operation",
              operation: operationMessage.operation,
            });
            for (const target of peers) {
              if (target === peer || target.socket.readyState !== WebSocket.OPEN) {
                continue;
              }
              if (target.ready) {
                target.socket.send(message);
              } else {
                target.pending.push(message);
              }
            }
          })().catch((error: unknown) => {
            console.error("Failed to persist document operation", error);
            sendSocketError(webSocket, "operation_persistence_failed");
          });
        });

        webSocket.on("close", () => {
          clearTimeout(peer.expirationTimer);
          peers.delete(peer);
          if (peers.size === 0) {
            rooms.delete(documentId);
          }
        });
      });
    })().catch((error: unknown) => {
      console.error("WebSocket upgrade failed", error);
      if (!socket.destroyed) {
        rejectUpgrade(socket, 403);
      }
    });
  });

  return {
    server,
    closeWebSockets: () => {
      for (const socket of webSocketServer.clients) {
        socket.terminate();
      }
      webSocketServer.close();
    },
  };
}

export async function startServer(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL must be set");
  }
  const port = Number(process.env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("PORT must be a valid TCP port");
  }
  const webOrigin = process.env.WEB_ORIGIN ?? "http://127.0.0.1:5173";
  const pool = new Pool({ connectionString });
  const application = createApplication(pool, webOrigin);
  const server = application.server;

  try {
    await pool.query("SELECT 1");
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
  } catch (error) {
    await pool.end();
    throw error;
  }

  const address = server.address();
  if (address === null || typeof address === "string") {
    await pool.end();
    throw new Error("Relay server did not bind to a TCP port");
  }
  console.log(`CollabText relay listening on ${address.address}:${address.port}`);

  const shutdown = (): void => {
    application.closeWebSockets();
    server.close(() => {
      void pool.end();
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
