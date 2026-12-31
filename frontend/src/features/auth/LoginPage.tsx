import { ArrowLeft, ArrowRight } from "lucide-react";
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
    <div className="relative flex min-h-screen flex-col overflow-x-clip bg-layer-0 text-ink-body">
      <div className="workspace-ambient" aria-hidden="true">
        <video
          src={AMBIENT_VIDEO_URL}
          autoPlay
          muted
          loop
          playsInline
          className="workspace-ambient-video"
        />
        <div className="workspace-ambient-crt" />
      </div>
      <div className="workspace-grid-lines" aria-hidden="true">
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>

      <header className="relative z-10 mx-auto flex h-16 w-full max-w-[1280px] items-center justify-between px-4 sm:px-6 lg:px-8">
        <Link
          to="/"
          className="inline-flex items-center transition-opacity duration-[150ms] ease-signature hover:opacity-80 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-4"
        >
          <ChronodocMark className="h-7 w-auto" />
        </Link>

        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm text-slate-400 transition-colors duration-[150ms] ease-signature hover:text-white focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-4"
        >
          <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
          <span>Back to home</span>
        </Link>
      </header>

      <main className="relative z-10 mx-auto flex w-full max-w-[1280px] flex-1 items-center px-4 py-10 sm:px-6 sm:py-14 lg:px-8">
        <div className="grid w-full grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
          <div className="lg:col-span-6 lg:pr-6">
            <p className="text-[clamp(2rem,3.8vw,3.25rem)] font-medium leading-[1.06] tracking-[-0.04em] text-white">
              Living documentation, grounded in every commit.
            </p>
            <p className="mt-5 max-w-[44ch] text-[15px] leading-relaxed text-slate-400">
              Generate structured technical docs from any GitHub repository and review every change as a clean diff before it goes live.
            </p>
            <p className="mt-8 max-w-[44ch] border-t border-white/[0.09] pt-5 text-[13px] leading-relaxed text-slate-400">
              New to Chronodoc? Continuing with GitHub or Google creates your workspace automatically.
            </p>
          </div>

          <div className="lg:col-span-5 lg:col-start-8">
            <section className="usage-bento-card w-full p-7 sm:p-9">
              <h1 className="text-[24px] font-medium tracking-[-0.03em] text-white">
                Sign in to Chronodoc
              </h1>
              <p className="mt-2 text-sm leading-relaxed text-slate-400">
                Sign in or create your workspace to continue.
              </p>

              {error && (
                <AlertBanner tone="error" className="mt-5">
                  {error.message}
                </AlertBanner>
              )}

              <div className="mt-7 space-y-3">
                <a
                  href={getOAuthLoginUrl("github")}
                  className="group flex h-12 w-full items-center justify-between rounded-xl bg-white px-4 text-sm font-medium text-slate-950 transition-colors duration-[150ms] ease-signature hover:bg-slate-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                >
                  <span className="inline-flex items-center gap-3">
                    <GitHubIcon className="h-[18px] w-[18px] shrink-0" />
                    <span>Continue with GitHub</span>
                  </span>
                  <ArrowRight
                    className="h-4 w-4 text-slate-500 transition-transform duration-[150ms] ease-signature group-hover:translate-x-0.5 group-hover:text-slate-950"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </a>

                <a
                  href={getOAuthLoginUrl("google")}
                  className="group flex h-12 w-full items-center justify-between rounded-xl border border-white/[0.12] bg-white/[0.04] px-4 text-sm font-medium text-white transition-colors duration-[150ms] ease-signature hover:border-white/[0.22] hover:bg-white/[0.08] focus-visible:outline focus-visible:outline-1 focus-visible:outline-focus-cyan focus-visible:outline-offset-2"
                >
                  <span className="inline-flex items-center gap-3">
                    <GoogleIcon className="h-[18px] w-[18px] shrink-0" />
                    <span>Continue with Google</span>
                  </span>
                  <ArrowRight
                    className="h-4 w-4 text-slate-500 transition-transform duration-[150ms] ease-signature group-hover:translate-x-0.5 group-hover:text-white"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </a>
              </div>

              <p className="mt-7 border-t border-white/[0.08] pt-5 text-xs leading-relaxed text-slate-400">
                Use GitHub for direct repository access. Additional providers can be linked later in account settings.
              </p>
            </section>
          </div>
        </div>
      </main>

      <footer className="relative z-10 mx-auto flex w-full max-w-[1280px] items-center justify-between px-4 pb-6 pt-2 text-xs text-slate-500 sm:px-6 lg:px-8">
        <span>Chronodoc</span>
        <span className="font-mono text-[11px] text-slate-500">
          OAuth 2.0 · Encrypted sessions
        </span>
      </footer>
    </div>
  );
}
