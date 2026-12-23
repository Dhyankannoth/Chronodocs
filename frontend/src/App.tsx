import { useEffect, useState } from "react";

const API_URL = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

interface UserProfile {
  id: string;
  email: string;
  name: string;
  token_balance: number;
  linked_providers: string[];
}

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const linked = params.get("linked");
    if (linked) {
      setNotice(`Connected ${linked} account.`);
      window.history.replaceState({}, "", window.location.pathname);
    }

    fetch(`${API_URL}/auth/me`, { credentials: "include" })
      .then(async (res) => {
        if (res.status === 401) {
          setUser(null);
          return;
        }
        if (!res.ok) {
          throw new Error(`Failed to load session (${res.status})`);
        }
        const data: UserProfile = await res.json();
        setUser(data);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not reach backend.");
      })
      .finally(() => setLoading(false));
  }, []);

  async function handleLogout() {
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`${API_URL}/auth/logout`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok && res.status !== 204) {
        throw new Error(`Logout failed (${res.status})`);
      }
      setUser(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Logout failed.");
    }
  }

  return (
    <main className="page">
      <div className="card">
        <div className="brand">Chronodoc</div>

        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}

        {loading ? (
          <p className="muted">Checking session...</p>
        ) : user ? (
          <section className="profile">
            <h1>Signed in as {user.name}</h1>
            <dl className="details">
              <div>
                <dt>Email</dt>
                <dd>{user.email}</dd>
              </div>
              <div>
                <dt>Token balance</dt>
                <dd>{user.token_balance.toLocaleString()}</dd>
              </div>
              <div>
                <dt>Linked providers</dt>
                <dd>{user.linked_providers.join(", ") || "none"}</dd>
              </div>
            </dl>

            <div className="actions">
              {!user.linked_providers.includes("github") && (
                <a className="btn btn-secondary" href={`${API_URL}/auth/github/link`}>
                  Connect GitHub
                </a>
              )}
              {!user.linked_providers.includes("google") && (
                <a className="btn btn-secondary" href={`${API_URL}/auth/google/link`}>
                  Connect Google
                </a>
              )}
              <button className="btn btn-danger" type="button" onClick={handleLogout}>
                Log out
              </button>
            </div>
          </section>
        ) : (
          <section className="login">
            <h1>Sign in</h1>
            <p className="muted">Test GitHub OAuth2 and Google OIDC login against the FastAPI backend.</p>
            <div className="actions">
              <a className="btn btn-github" href={`${API_URL}/auth/github/login`}>
                Continue with GitHub
              </a>
              <a className="btn btn-google" href={`${API_URL}/auth/google/login`}>
                Continue with Google
              </a>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
