"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { CatchLogo } from "@/components/shell/CatchLogo";
import { useAuth } from "@/lib/auth";
import { useAppStore } from "@/lib/store";

const OAUTH_ERRORS: Record<string, string> = {
  access_denied: "Google sign-in was cancelled.",
  invalid_state: "Security check expired. Please try signing in again.",
  token_exchange_failed: "Could not complete Google sign-in. Please retry.",
  userinfo_failed: "Could not load your Google profile. Please retry.",
  unverified_email: "Your Google account email must be verified.",
  google_not_configured: "Google sign-in is not configured on this server yet.",
};

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
    </svg>
  );
}

function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { login } = useAuth();
  const { refreshRecentVideos } = useAppStore();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    const errCode = searchParams.get("error");
    if (errCode) {
      setError(OAUTH_ERRORS[errCode] || "Could not sign in with Google. Please try again.");
    }
  }, [searchParams]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const res = await login(email.trim(), password);
      if (!res.ok) {
        setError(res.error || "Invalid email or password.");
        return;
      }
      await refreshRecentVideos();
      router.push("/?view=library");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 flex items-center justify-center p-6 bg-canvas overflow-y-auto">
      <div className="w-full max-w-[400px] rounded-2xl bg-card border border-line shadow-card p-7 space-y-5">
        <div className="flex flex-col items-center text-center space-y-2">
          <CatchLogo size={36} className="text-text" />
          <h1 className="text-[20px] font-semibold tracking-tight text-text">Sign in to Catch</h1>
          <p className="text-12 text-text-muted">Access your private clips, uploads, and caption studio.</p>
        </div>

        <a
          href="/api/auth/google"
          className="w-full h-10 rounded-xl bg-white hover:bg-neutral-100 text-[#111216] text-13 font-semibold flex items-center justify-center gap-2.5 transition-colors shadow-sm"
        >
          <GoogleIcon />
          <span>Continue with Google</span>
        </a>

        <div className="relative flex items-center">
          <div className="flex-1 border-t border-line" />
          <span className="px-2.5 text-[10.5px] uppercase tracking-wider text-text-tertiary">or</span>
          <div className="flex-1 border-t border-line" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="login-email" className="text-12 font-medium text-text-2">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@studio.com"
              className="w-full h-10 px-3 rounded-xl bg-recessed border border-hairline text-13 text-text placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/55"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="login-password" className="text-12 font-medium text-text-2">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              className="w-full h-10 px-3 rounded-xl bg-recessed border border-hairline text-13 text-text placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/55"
            />
          </div>

          {error && (
            <div className="text-12 text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={isSubmitting}
            className="w-full h-10 rounded-xl bg-primary hover:bg-primary-hover disabled:opacity-50 text-white text-13 font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            {isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{isSubmitting ? "Signing in..." : "Sign in"}</span>
          </button>
        </form>

        <p className="text-center text-12 text-text-muted">
          New to Catch?{" "}
          <Link href="/signup" className="text-primary hover:underline font-medium">
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="flex-1 bg-canvas" />}>
      <LoginForm />
    </Suspense>
  );
}
