import { useEffect, useRef, useState, type FormEvent } from "react";
import { RgaDocument, type Operation } from "../../../packages/crdt/src/index.js";
import { serverMessageSchema } from "../../../packages/crdt/src/protocol.js";
import {
  shareDocument,
  type DocumentSummary,
} from "./api.js";
import { applyTextChange } from "./edit.js";
import { getReplicaId, LocalDocumentStore } from "./local-store.js";

type EditorProps = {
  document: DocumentSummary;
  onBack: () => void;
};

export function Editor({ document, onBack }: EditorProps) {
  const documentRef = useRef<RgaDocument | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  const storeRef = useRef<LocalDocumentStore | null>(null);
  const replicaIdRef = useRef("");
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const syncedRef = useRef(false);
  const persistenceFailedRef = useRef(false);
  const offlineModeRef = useRef(false);
  const connectionModeRef = useRef<((offline: boolean) => void) | null>(null);
  const [text, setText] = useState("");
  const [ready, setReady] = useState(false);
  const [connected, setConnected] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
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
    let localStore: LocalDocumentStore | null = null;
    offlineModeRef.current = false;
    setOfflineMode(false);
    setReady(false);
    setConnected(false);
    setText("");
    setStatus("Connecting...");
    setRole(document.role);
    documentRef.current = null;
    storeRef.current = null;
    syncedRef.current = false;
    persistenceFailedRef.current = false;
    persistQueueRef.current = Promise.resolve();
    connectionModeRef.current = null;

    function connect(): void {
      if (
        !active ||
        offlineModeRef.current ||
        localStore === null ||
        documentRef.current === null
      ) {
        return;
      }
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${scheme}//${window.location.host}/ws?documentId=${encodeURIComponent(document.id)}`;
      const socket = new WebSocket(url);
      currentSocket = socket;
      socketRef.current = socket;

      socket.onopen = () => {
        if (active && !offlineModeRef.current && socketRef.current === socket) {
          setStatus("Synchronizing local edits...");
          void persistQueueRef.current
            .then(() => {
              if (persistenceFailedRef.current) {
                throw new Error("Local edits could not be saved.");
              }
              const currentDocument = documentRef.current;
              if (
                active &&
                currentDocument !== null &&
                socket.readyState === WebSocket.OPEN
              ) {
                socket.send(
                  JSON.stringify({
                    type: "sync",
                    replicaId: replicaIdRef.current,
                    summary: currentDocument.getVersionSummary(),
                  }),
                );
              }
            })
            .catch((error: unknown) => {
              setStatus(
                error instanceof Error
                  ? `Could not save local edits: ${error.message}`
                  : "Could not save local edits.",
              );
              socket.close();
            });
        }
      };

      let messageQueue = Promise.resolve();
      socket.onmessage = (event: MessageEvent<string>) => {
        messageQueue = messageQueue
          .then(async () => {
            if (
              !active ||
              offlineModeRef.current ||
              socketRef.current !== socket
            ) {
              return;
            }
            let payload: unknown;
            try {
              payload = JSON.parse(event.data);
            } catch (error) {
              if (error instanceof SyntaxError) {
                throw new Error("Received an invalid server message.");
              }
              throw error;
            }
            const parsed = serverMessageSchema.safeParse(payload);
            if (!parsed.success) {
              throw new Error("Received an unsupported server message.");
            }

            const message = parsed.data;
            if (message.type === "sync") {
              if (message.replicaId !== replicaIdRef.current) {
                throw new Error("The relay returned an unexpected replica ID.");
              }
              const currentDocument = documentRef.current;
              if (currentDocument === null || localStore === null) {
                throw new Error("The local document is unavailable.");
              }
              await localStore.saveOperations(document.id, message.operations);
              for (const operation of message.operations) {
                currentDocument.apply(operation);
              }
              await persistQueueRef.current;
              if (
                !active ||
                offlineModeRef.current ||
                socketRef.current !== socket
              ) {
                return;
              }
              const missing = currentDocument.getMissingOperations(
                message.summary,
              );
              setRole(message.role);
              if (message.role !== "viewer") {
                for (const operation of missing) {
                  socket.send(
                    JSON.stringify({ type: "operation", operation }),
                  );
                }
              }
              setText(currentDocument.toString());
              setReady(true);
              syncedRef.current = true;
              setConnected(true);
              setStatus("Connected");
              return;
            }
            if (message.type === "operation") {
              const currentDocument = documentRef.current;
              if (currentDocument !== null && localStore !== null) {
                await localStore.saveOperations(document.id, [
                  message.operation,
                ]);
                if (currentDocument.apply(message.operation)) {
                  setText(currentDocument.toString());
                }
              } else {
                throw new Error("Local document storage is unavailable.");
              }
              return;
            }

            throw new Error(`The relay reported an error: ${message.code}`);
          })
          .catch((error: unknown) => {
            if (active) {
              setStatus(
                error instanceof Error
                  ? error.message
                  : "Could not synchronize the document.",
              );
            }
            socket.close();
          });
      };

      socket.onerror = () => {
        socket.close();
      };

      socket.onclose = () => {
        const isCurrentSocket = socketRef.current === socket;
        syncedRef.current = false;
        if (isCurrentSocket) {
          socketRef.current = null;
        }
        if (!active || offlineModeRef.current || !isCurrentSocket) {
          return;
        }
        setConnected(false);
        setStatus("Offline. Local edits will sync after reconnecting.");
        retryTimer = window.setTimeout(connect, 1200);
      };
    }

    function changeConnectionMode(offline: boolean): void {
      offlineModeRef.current = offline;
      setOfflineMode(offline);
      if (offline) {
        if (retryTimer !== undefined) {
          window.clearTimeout(retryTimer);
          retryTimer = undefined;
        }
        syncedRef.current = false;
        setConnected(false);
        setStatus("Offline mode. Local edits will sync when you go online.");
        const socket = socketRef.current;
        socketRef.current = null;
        socket?.close();
        return;
      }

      setStatus("Connecting and synchronizing local edits...");
      connect();
    }

    connectionModeRef.current = changeConnectionMode;

    void (async () => {
      try {
        localStore = await LocalDocumentStore.open(window.indexedDB);
        if (!active) {
          localStore.close();
          return;
        }
        storeRef.current = localStore;
        replicaIdRef.current = getReplicaId(document.id);
        const cachedOperations = await localStore.loadOperations(document.id);
        if (!active) {
          return;
        }
        const localDocument = new RgaDocument(replicaIdRef.current);
        for (const operation of cachedOperations) {
          localDocument.apply(operation);
        }
        documentRef.current = localDocument;
        setText(localDocument.toString());
        setReady(true);
        if (offlineModeRef.current) {
          setStatus("Offline mode. Local edits will sync when you go online.");
        } else {
          setStatus("Local document ready. Connecting...");
          connect();
        }
      } catch (error) {
        if (active) {
          setStatus(
            error instanceof Error
              ? `Could not open local document storage: ${error.message}`
              : "Could not open local document storage.",
          );
        }
      }
    })();

    return () => {
      active = false;
      if (retryTimer !== undefined) {
        window.clearTimeout(retryTimer);
      }
      offlineModeRef.current = true;
      connectionModeRef.current = null;
      socketRef.current = null;
      currentSocket?.close();
      localStore?.close();
      storeRef.current = null;
      documentRef.current = null;
    };
  }, [document.id, document.role]);

  function toggleConnectionMode(): void {
    connectionModeRef.current?.(!offlineModeRef.current);
  }

  function edit(nextText: string): void {
    const currentDocument = documentRef.current;
    const localStore = storeRef.current;
    if (
      currentDocument === null ||
      localStore === null ||
      persistenceFailedRef.current
    ) {
      setStatus("Local document storage is not ready.");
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
    if (operations.length === 0) {
      return;
    }

    persistQueueRef.current = persistQueueRef.current
      .then(async () => {
        await localStore.saveOperations(document.id, operations);
        const socket = socketRef.current;
        if (
          syncedRef.current &&
          socket?.readyState === WebSocket.OPEN
        ) {
          for (const operation of operations) {
            try {
              socket.send(JSON.stringify({ type: "operation", operation }));
            } catch {
              setStatus("Edit saved locally. Waiting to reconnect.");
              break;
            }
          }
        }
      })
      .catch((error: unknown) => {
        persistenceFailedRef.current = true;
        setReady(false);
        setStatus(
          error instanceof Error
            ? `Could not save local edits: ${error.message}`
            : "Could not save local edits.",
        );
      });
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
          All documents
        </button>
        <div className="connection-controls">
          <div className="save-status">
            <span className={`status-dot ${ready ? "online" : ""}`} />
            <span>{status}</span>
          </div>
          <button
            className="primary-button connection-mode-button"
            type="button"
            aria-pressed={offlineMode}
            disabled={!ready}
            onClick={toggleConnectionMode}
          >
            {offlineMode ? "Go online" : "Work offline"}
          </button>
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
          <button className="primary-button" disabled={sharing || !connected}>
            {sharing ? "Sharing..." : "Invite"}
          </button>
          {shareMessage && <p className="share-message" role="status">{shareMessage}</p>}
        </form>
      )}
    </section>
  );
}
