"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { CatchLogo } from "@/components/shell/CatchLogo";
import { useAuth } from "@/lib/auth";
import { useAppStore } from "@/lib/store";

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

export default function SignupPage() {
  const router = useRouter();
  const { signup } = useAuth();
  const { refreshRecentVideos } = useAppStore();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setIsSubmitting(true);
    try {
      const res = await signup(email.trim(), password, name.trim());
      if (!res.ok) {
        setError(res.error || "Could not create account.");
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
          <h1 className="text-[20px] font-semibold tracking-tight text-text">Create your account</h1>
          <p className="text-12 text-text-muted">Start clipping videos with your own private workspace.</p>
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
            <label htmlFor="signup-name" className="text-12 font-medium text-text-2">
              Name
            </label>
            <input
              id="signup-name"
              type="text"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Alex Rivera"
              className="w-full h-10 px-3 rounded-xl bg-recessed border border-hairline text-13 text-text placeholder:text-text-tertiary focus:outline-none focus:ring-2 focus:ring-primary/55"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="signup-email" className="text-12 font-medium text-text-2">
              Email
            </label>
            <input
              id="signup-email"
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
            <label htmlFor="signup-password" className="text-12 font-medium text-text-2">
              Password
            </label>
            <input
              id="signup-password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="At least 8 characters"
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
            <span>{isSubmitting ? "Creating account..." : "Create account"}</span>
          </button>
        </form>

        <p className="text-center text-12 text-text-muted">
          Already have an account?{" "}
          <Link href="/login" className="text-primary hover:underline font-medium">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
