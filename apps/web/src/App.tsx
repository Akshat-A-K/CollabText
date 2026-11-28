import { useEffect, useState } from "react";
import { ApiError, getCurrentUser, logout } from "./api.js";
import type { DocumentSummary, User } from "./api.js";
import { AuthPanel } from "./AuthPanel.js";
import { DocumentsView } from "./DocumentsView.js";
import { Editor } from "./Editor.js";

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [selectedDocument, setSelectedDocument] =
    useState<DocumentSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [startupError, setStartupError] = useState("");

  useEffect(() => {
    let active = true;
    getCurrentUser()
      .then((currentUser) => {
        if (active) {
          setUser(currentUser);
        }
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        if (error instanceof ApiError && error.status === 401) {
          setUser(null);
        } else {
          setStartupError("Could not reach CollabText. Start the relay server and try again.");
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

  async function signOut(): Promise<void> {
    try {
      await logout();
      setSelectedDocument(null);
      setUser(null);
    } catch {
      setStartupError("Could not sign out. Please try again.");
    }
  }

  if (loading) {
    return <main className="loading-screen">Opening your workspace...</main>;
  }

  if (user === null) {
    if (startupError) {
      return (
        <main className="auth-page">
          <section className="auth-card">
            <div className="brand-mark" aria-hidden="true">C</div>
            <h1>CollabText is offline</h1>
            <p className="form-error" role="alert">{startupError}</p>
            <button
              className="primary-button full-width"
              onClick={() => window.location.reload()}
            >
              Try again
            </button>
          </section>
        </main>
      );
    }
    return <AuthPanel onAuthenticated={setUser} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          className="wordmark"
          onClick={() => setSelectedDocument(null)}
          aria-label="CollabText home"
        >
          <span className="brand-mark small" aria-hidden="true">C</span>
          <span>CollabText</span>
        </button>
        <div className="account-menu">
          <span className="user-email">{user.email}</span>
          <button className="quiet-button" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </header>
      {selectedDocument === null ? (
        <DocumentsView onOpen={setSelectedDocument} />
      ) : (
        <Editor
          document={selectedDocument}
          onBack={() => setSelectedDocument(null)}
        />
      )}
      {startupError && (
        <p className="account-error" role="alert">{startupError}</p>
      )}
    </div>
  );
}
