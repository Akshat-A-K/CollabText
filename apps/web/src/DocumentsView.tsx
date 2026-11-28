import { useEffect, useState, type FormEvent } from "react";
import {
  createDocument,
  listDocuments,
  type DocumentSummary,
} from "./api.js";

type DocumentsViewProps = {
  onOpen: (document: DocumentSummary) => void;
};

export function DocumentsView({ onOpen }: DocumentsViewProps) {
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let active = true;
    listDocuments()
      .then((result) => {
        if (active) {
          setDocuments(result);
        }
      })
      .catch(() => {
        if (active) {
          setError("Could not load your documents.");
        }
      })
      .finally(() => {
        if (active) {
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError("");
    setCreating(true);
    try {
      onOpen(await createDocument(title));
    } catch {
      setError("Could not create the document. Please try again.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <section className="workspace">
      <div className="section-heading">
        <div>
          <h1>Your documents</h1>
          <p className="muted">Open a document or create one.</p>
        </div>
      </div>

      <form className="create-document" onSubmit={(event) => void submit(event)}>
        <label className="sr-only" htmlFor="document-title">New document title</label>
        <input
          id="document-title"
          placeholder="Untitled document"
          required
          maxLength={120}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        <button className="primary-button" disabled={creating}>
        {creating ? "Creating..." : "New document"}
        </button>
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}

      {loading ? (
        <p className="muted">Loading documents...</p>
      ) : documents.length === 0 ? (
        <div className="empty-state">
          <h2>No documents yet</h2>
          <p className="muted">Create a document to get started.</p>
        </div>
      ) : (
        <div className="document-grid">
          {documents.map((document) => (
            <button
              className="document-card"
              key={document.id}
              onClick={() => onOpen(document)}
            >
              <span className="document-icon" aria-hidden="true">DOC</span>
              <span className="document-card-title">{document.title}</span>
              <span className="document-card-role">{document.role}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
