import { useEffect, useRef, useState, type FormEvent } from "react";
import { RgaDocument, type Operation } from "../../../packages/crdt/src/index.js";
import { serverMessageSchema } from "../../../packages/crdt/src/protocol.js";
import {
  shareDocument,
  type DocumentSummary,
} from "./api.js";
import { applyTextChange } from "./edit.js";

type EditorProps = {
  document: DocumentSummary;
  onBack: () => void;
};

export function Editor({ document, onBack }: EditorProps) {
  const documentRef = useRef<RgaDocument | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const [text, setText] = useState("");
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState("Connecting...");
  const [role, setRole] = useState(document.role);
  const [shareEmail, setShareEmail] = useState("");
  const [shareRole, setShareRole] = useState<"editor" | "viewer">("editor");
  const [shareMessage, setShareMessage] = useState("");
  const [sharing, setSharing] = useState(false);

  useEffect(() => {
    let active = true;
    let retryTimer: number | undefined;
    let currentSocket: WebSocket | null = null;
    setReady(false);
    setText("");
    setStatus("Connecting...");
    setRole(document.role);
    documentRef.current = null;

    function connect(): void {
      if (!active) {
        return;
      }
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${scheme}//${window.location.host}/ws?documentId=${encodeURIComponent(document.id)}`;
      const socket = new WebSocket(url);
      currentSocket = socket;
      socketRef.current = socket;

      socket.onopen = () => {
        if (active) {
          setStatus("Securing your connection...");
        }
      };

      socket.onmessage = (event: MessageEvent<string>) => {
        let payload: unknown;
        try {
          payload = JSON.parse(event.data);
        } catch (error) {
          if (error instanceof SyntaxError) {
            setStatus("Received an invalid server message.");
            socket.close();
            return;
          }
          throw error;
        }
        const parsed = serverMessageSchema.safeParse(payload);
        if (!parsed.success) {
          setStatus("Received an unsupported server message.");
          socket.close();
          return;
        }

        const message = parsed.data;
        if (message.type === "sync") {
          const nextDocument = new RgaDocument(message.replicaId);
          for (const operation of message.operations) {
            nextDocument.apply(operation);
          }
          documentRef.current = nextDocument;
          setText(nextDocument.toString());
          setRole(message.role);
          setReady(true);
          setStatus("Connected");
          return;
        }
        if (message.type === "operation") {
          const currentDocument = documentRef.current;
          if (currentDocument?.apply(message.operation)) {
            setText(currentDocument.toString());
          }
          return;
        }

        setStatus("Could not save an edit. Reconnecting...");
        socket.close();
      };

      socket.onerror = () => {
        socket.close();
      };

      socket.onclose = () => {
        if (!active) {
          return;
        }
        setReady(false);
        setStatus("Connection lost. Reconnecting...");
        retryTimer = window.setTimeout(connect, 1200);
      };
    }

    connect();
    return () => {
      active = false;
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
      }
      socketRef.current = null;
      currentSocket?.close();
      documentRef.current = null;
    };
  }, [document.id, document.role]);

  function edit(nextText: string): void {
    const currentDocument = documentRef.current;
    const socket = socketRef.current;
    if (currentDocument === null || socket?.readyState !== WebSocket.OPEN) {
      setReady(false);
      setStatus("Connection interrupted. Editing is paused while reconnecting.");
      return;
    }

    let operations: Operation[];
    try {
      operations = applyTextChange(currentDocument, nextText);
    } catch (error) {
      setStatus(
        error instanceof Error
          ? error.message
          : "Could not apply this edit to the document.",
      );
      return;
    }
    setText(currentDocument.toString());
    for (const operation of operations) {
      socket.send(
        JSON.stringify({
          type: "operation",
          operation,
        }),
      );
    }
  }

  async function submitShare(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setShareMessage("");
    setSharing(true);
    try {
      await shareDocument(document.id, shareEmail, shareRole);
      setShareMessage(`Shared with ${shareEmail.trim()}.`);
      setShareEmail("");
    } catch {
      setShareMessage("Could not share the document. Check the email and try again.");
    } finally {
      setSharing(false);
    }
  }

  const canEdit = role !== "viewer";

  return (
    <section className="editor-page">
      <div className="editor-toolbar">
        <button className="quiet-button" onClick={onBack}>
          <span aria-hidden="true">←</span> All documents
        </button>
        <div className="save-status">
          <span className={`status-dot ${ready ? "online" : ""}`} />
          <span>{status}</span>
        </div>
      </div>

      <div className="editor-heading">
        <p className="eyebrow">SHARED DOCUMENT</p>
        <h1>{document.title}</h1>
        <p className="muted">
          {canEdit ? "Your changes sync as you type." : "You have view-only access."}
        </p>
      </div>

      <div className="paper">
        <textarea
          aria-label="Document text"
          className="document-editor"
          disabled={!ready || !canEdit}
          onChange={(event) => edit(event.target.value)}
          placeholder={ready ? "Start writing..." : "Connecting to document..."}
          spellCheck
          value={text}
        />
        <div className="paper-footer">
          <span>{[...text].length} characters</span>
          <span>Plain text</span>
        </div>
      </div>

      {role === "owner" && (
        <form className="share-panel" onSubmit={(event) => void submitShare(event)}>
          <div>
            <h2>Share this document</h2>
            <p className="muted">Invite an existing CollabText account.</p>
          </div>
          <label className="sr-only" htmlFor="share-email">Collaborator email</label>
          <input
            id="share-email"
            type="email"
            required
            placeholder="name@example.com"
            value={shareEmail}
            onChange={(event) => setShareEmail(event.target.value)}
          />
          <label className="sr-only" htmlFor="share-role">Permission</label>
          <select
            id="share-role"
            value={shareRole}
            onChange={(event) => {
              const role = event.target.value;
              if (role === "editor" || role === "viewer") {
                setShareRole(role);
              }
            }}
          >
            <option value="editor">Can edit</option>
            <option value="viewer">Can view</option>
          </select>
          <button className="primary-button" disabled={sharing || !ready}>
            {sharing ? "Sharing..." : "Invite"}
          </button>
          {shareMessage && <p className="share-message" role="status">{shareMessage}</p>}
        </form>
      )}
    </section>
  );
}
