import { useState, type FormEvent } from "react";
import { authenticate } from "./api.js";
import type { User } from "./api.js";

type AuthPanelProps = {
  onAuthenticated: (user: User) => void;
};

function messageFor(error: unknown): string {
  if (error instanceof Error) {
    if (error.message === "email_already_registered") {
      return "An account already uses this email address.";
    }
    if (error.message === "invalid_credentials") {
      return "The email or password is incorrect.";
    }
    if (error.message === "request_failed") {
      return "The server returned an unexpected response.";
    }
  }
  return "Could not sign in. Check your connection and try again.";
}

export function AuthPanel({ onAuthenticated }: AuthPanelProps) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      onAuthenticated(await authenticate(mode, email, password));
    } catch (requestError) {
      setError(messageFor(requestError));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
        <div className="auth-brand">
          <div className="brand-mark" aria-hidden="true">C</div>
          <span>CollabText</span>
        </div>
        <h1>{mode === "login" ? "Sign in" : "Create an account"}</h1>
        <p className="muted">
          {mode === "login"
            ? "Sign in to open your documents."
            : "Create an account to create and share documents."}
        </p>
        <form className="stack-form" onSubmit={(event) => void submit(event)}>
          <label>
            Email address
            <input
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label>
            Password
            <input
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              minLength={mode === "register" ? 12 : 1}
              maxLength={128}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            {mode === "register" && (
              <span className="field-note">Use at least 12 characters.</span>
            )}
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button full-width" disabled={submitting}>
            {submitting
              ? "Please wait..."
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>
        <p className="switch-mode">
          {mode === "login" ? "New to CollabText?" : "Already have an account?"}{" "}
          <button
            className="text-button"
            type="button"
            onClick={() => {
              setMode(mode === "login" ? "register" : "login");
              setError("");
            }}
          >
            {mode === "login" ? "Create an account" : "Sign in"}
          </button>
        </p>
      </section>
    </main>
  );
}
