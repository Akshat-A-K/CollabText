import { z } from "zod";

const userSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
});

const authResponseSchema = z.object({ user: userSchema });

const documentSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  role: z.enum(["owner", "editor", "viewer"]),
  updated_at: z.string().optional(),
});

const documentListSchema = z.object({
  documents: z.array(documentSchema),
});

const singleDocumentSchema = z.object({
  document: documentSchema,
});

const emptyResponseSchema = z.undefined();

export type User = z.infer<typeof userSchema>;
export type DocumentSummary = z.infer<typeof documentSchema>;

export class ApiError extends Error {
  public constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(code);
  }
}

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
  });
  const text = await response.text();
  let payload: unknown;
  if (text !== "") {
    try {
      payload = JSON.parse(text);
    } catch (error) {
      if (error instanceof SyntaxError) {
        throw new Error("The server returned invalid JSON");
      }
      throw error;
    }
  }

  if (!response.ok) {
    const errorResponse = z
      .object({ error: z.string() })
      .safeParse(payload);
    throw new ApiError(
      response.status,
      errorResponse.success ? errorResponse.data.error : "request_failed",
    );
  }

  const result = schema.safeParse(payload);
  if (!result.success) {
    throw new Error("The server returned an invalid response");
  }
  return result.data;
}

export function getCurrentUser(): Promise<User> {
  return request("/api/auth/me", authResponseSchema).then((result) => result.user);
}

export function authenticate(
  mode: "login" | "register",
  email: string,
  password: string,
): Promise<User> {
  return request(
    `/api/auth/${mode}`,
    authResponseSchema,
    {
      method: "POST",
      body: JSON.stringify({ email, password }),
    },
  ).then((result) => result.user);
}

export function logout(): Promise<void> {
  return request("/api/auth/logout", emptyResponseSchema, { method: "POST" });
}

export function listDocuments(): Promise<DocumentSummary[]> {
  return request("/api/documents", documentListSchema).then(
    (result) => result.documents,
  );
}

export function createDocument(title: string): Promise<DocumentSummary> {
  return request("/api/documents", singleDocumentSchema, {
    method: "POST",
    body: JSON.stringify({ title }),
  }).then((result) => result.document);
}

export function shareDocument(
  documentId: string,
  email: string,
  role: "editor" | "viewer",
): Promise<void> {
  return request(
    `/api/documents/${encodeURIComponent(documentId)}/share`,
    emptyResponseSchema,
    {
      method: "POST",
      body: JSON.stringify({ email, role }),
    },
  );
}
