import { Link, Navigate } from "react-router-dom";
import { getOAuthLoginUrl } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { ChronodocMark } from "../../components/ChronodocMark";
import { AlertBanner, Spinner } from "../../components/ui";

const AMBIENT_VIDEO_URL =
  "https://assets.21st.dev/42nd/studio/e7a55714bccaf7e89812e8793442a0b795a2a041a01051a4490ef5392799b56d/assets/glass.mp4";

function GitHubIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
    </svg>
  );
}

function GoogleIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M21.805 10.023H12v3.955h5.616c-.242 1.304-.978 2.41-2.084 3.152v2.617h3.37c1.973-1.816 3.103-4.492 3.103-7.667 0-.736-.066-1.445-.2-2.057Z"
        fill="#4285F4"
      />
      <path
        d="M12 22c2.813 0 5.174-.932 6.898-2.523l-3.37-2.617c-.934.626-2.13.996-3.528.996-2.713 0-5.012-1.832-5.833-4.294H2.683v2.701A10.42 10.42 0 0 0 12 22Z"
        fill="#34A853"
      />
      <path
        d="M6.167 13.562A6.26 6.26 0 0 1 5.837 12c0-.542.094-1.069.33-1.562V7.737H2.683A10.42 10.42 0 0 0 1.58 12c0 1.682.403 3.275 1.103 4.263l3.484-2.701Z"
        fill="#FBBC05"
      />
      <path
        d="M12 6.144c1.53 0 2.904.526 3.984 1.559l2.988-2.988C17.169 3.035 14.808 2 12 2a10.42 10.42 0 0 0-9.317 5.737l3.484 2.701C6.988 7.976 9.287 6.144 12 6.144Z"
        fill="#EA4335"
      />
    </svg>
  );
}

export function LoginPage() {
  const { user, isLoading, error } = useAuth();

  if (isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-layer-0 text-ink-body">
        <Spinner label="Checking session" />
      </div>
    );
  }

  if (user) {
    return <Navigate to="/projects" replace />;
  }

  return (
    <div className="relative flex min-h-screen flex-col items-center justify-center overflow-hidden bg-layer-0 px-4 py-12 text-ink-body">
      {/* Subtle ambient glass + CRT permitted behind /login (hidden under prefers-reduced-motion) */}
      <video
        src={AMBIENT_VIDEO_URL}
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
        className="ambient-backdrop-video"
      />
      <div className="ambient-backdrop-crt" aria-hidden="true" />
      <div className="ambient-grid-lines" aria-hidden="true">
        <i />
        <i className="hidden sm:block" />
        <i />
        <i className="hidden sm:block" />
        <i />
      </div>

      <div className="relative z-10 w-full max-w-sm rounded-ui-lg border border-hairline-strong bg-layer-2/95 p-8 backdrop-blur-md">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-ink-display transition-opacity duration-[140ms] hover:opacity-80 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-4"
        >
          <ChronodocMark className="h-5 w-5" />
          <span className="text-[17px] font-medium tracking-[-0.03em]">
            Chronodoc
          </span>
        </Link>

        <p className="mt-6 text-[11px] font-normal uppercase tracking-[0.22em] text-ink-muted">
          Workspace Access
        </p>
        <h1 className="mt-2 text-2xl font-medium tracking-[-0.04em] text-ink-display">
          Sign in to Chronodoc
        </h1>
        <p className="mt-2 text-[13px] leading-relaxed text-ink-secondary">
          Keep technical documentation in sync with your codebase through reviewable diffs.
        </p>

        {error && (
          <AlertBanner tone="error" className="mt-5">
            {error.message}
          </AlertBanner>
        )}

        <div className="mt-6 space-y-2.5">
          <a
            href={getOAuthLoginUrl("github")}
            className="inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-ui-md bg-ink-display px-4 text-[13px] font-medium text-ink-inverse transition-colors duration-[140ms] ease-signature hover:bg-ink-body focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
          >
            <GitHubIcon className="h-4 w-4" />
            <span>Continue with GitHub</span>
          </a>

          <a
            href={getOAuthLoginUrl("google")}
            className="inline-flex h-10 w-full items-center justify-center gap-2.5 rounded-ui-md border border-hairline bg-layer-4 px-4 text-[13px] font-medium text-ink-body transition-[background-color,border-color,color] duration-[140ms] ease-signature hover:border-hairline-strong hover:text-ink-display focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
          >
            <GoogleIcon className="h-4 w-4" />
            <span>Continue with Google</span>
          </a>
        </div>

        <p className="mt-6 border-t border-hairline-subtle pt-4 text-xs leading-relaxed text-ink-muted">
          Use your GitHub or Google account. Additional providers can be linked later in account settings.
        </p>
      </div>
    </div>
  );
}
