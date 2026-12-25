"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AlertCircle, RefreshCw, Sparkles } from "lucide-react";
import { useLibrary } from "@/hooks/useLibrary";
import { useAuth } from "@/lib/auth";
import { CatchLogo } from "@/components/shell/CatchLogo";
import { FirstRunHero } from "@/components/home/FirstRunHero";
import { LibraryGrid } from "@/components/library/LibraryGrid";
import LibraryLoading from "@/app/loading";

function HomePageContent() {
  const searchParams = useSearchParams();
  const view = searchParams.get("view");
  const { user, isLoading: authLoading } = useAuth();
  const { status, count, error, refetch } = useLibrary();

  const [hasVideosHint, setHasVideosHint] = useState<boolean>(false);
  const [neutralGracePassed, setNeutralGracePassed] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    try {
      const stored = localStorage.getItem("catch_has_videos");
      if (stored !== null) {
        setHasVideosHint(stored === "true");
      }
    } catch {
      /* ignore */
    }

    const timer = setTimeout(() => {
      setNeutralGracePassed(true);
    }, 150);
    return () => clearTimeout(timer);
  }, []);

  // SaaS Auth Gate: show polished Catch Web landing/sign-in page when not signed in
  if (mounted && !authLoading && !user) {
    return (
      <div className="flex-1 w-full overflow-y-auto overflow-x-hidden bg-canvas relative">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[520px] overflow-hidden"
        >
          <div className="absolute left-1/2 -top-28 -translate-x-1/2 w-[880px] h-[420px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(124,92,255,0.20)_0%,rgba(124,92,255,0.06)_42%,transparent_72%)] blur-2xl" />
        </div>

        <div className="relative max-w-[820px] mx-auto px-6 pt-20 sm:pt-24 pb-16 flex flex-col items-center text-center">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 mb-6 rounded-full bg-primary/10 border border-primary/25 text-primary text-[11.5px] font-semibold">
            <Sparkles className="w-3.5 h-3.5" />
            <span>Catch Web SaaS</span>
          </div>

          <div className="w-12 h-12 mb-5 rounded-2xl bg-card border border-line shadow-card flex items-center justify-center">
            <CatchLogo size={28} className="text-text" />
          </div>

          <h1 className="text-[32px] sm:text-[44px] font-semibold tracking-[-0.03em] text-text leading-[1.12] max-w-[660px]">
            Turn long videos into{" "}
            <span className="bg-gradient-to-r from-[#8E73FF] via-[#7C5CFF] to-[#B09CFF] bg-clip-text text-transparent">
              viral shorts
            </span>{" "}
            in minutes
          </h1>

          <p className="text-[15px] text-text-secondary leading-relaxed max-w-[520px] mt-4">
            Sign in to access your private video library, AI clip finder, full-width Premiere-style NLE timeline, and word-by-word viral captions.
          </p>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-7">
            <Link
              href="/signup"
              className="h-11 px-6 rounded-xl bg-primary hover:bg-primary-hover text-white text-[13.5px] font-semibold flex items-center transition-colors shadow-[0_6px_24px_rgba(124,92,255,0.35)]"
            >
              Create free account
            </Link>
            <a
              href="/api/auth/google"
              className="h-11 px-5 rounded-xl bg-white hover:bg-neutral-100 text-[#111216] text-[13.5px] font-semibold flex items-center gap-2 transition-colors shadow-sm"
            >
              <svg viewBox="0 0 24 24" className="w-4 h-4 shrink-0" aria-hidden="true">
                <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
              </svg>
              <span>Continue with Google</span>
            </a>
            <Link
              href="/login"
              className="h-11 px-5 rounded-xl border border-line bg-card hover:bg-card-hover text-text text-[13.5px] font-medium flex items-center transition-colors"
            >
              Sign in
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // 1. Loading State
  if (status === "loading") {
    if (mounted && hasVideosHint) {
      return <LibraryLoading />;
    }
    if (!mounted || !neutralGracePassed) {
      return <div className="flex-1 bg-canvas" />;
    }
    return view === "library" ? <LibraryGrid /> : <FirstRunHero />;
  }

  // 2. Error State
  if (status === "error") {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-canvas text-center select-none overflow-y-auto">
        <div className="max-w-md w-full flex flex-col items-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-red-500/10 text-red-500 flex items-center justify-center">
            <AlertCircle className="w-6 h-6" />
          </div>

          <div className="space-y-1.5">
            <h2 className="text-[18px] font-semibold text-text-primary">
              We couldn't load your library
            </h2>
            {error && (
              <p className="text-[13px] text-text-tertiary font-mono break-words">
                {error}
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={() => refetch()}
            className="h-9 px-4 rounded-md bg-primary hover:bg-primary-hover text-white text-[13px] font-medium flex items-center gap-2 transition-colors cursor-pointer shadow-xs"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Try again</span>
          </button>
        </div>
      </div>
    );
  }

  // 3. If explicit view=library or count > 0, show Library Grid
  if (count > 0 || view === "library") {
    return <LibraryGrid />;
  }

  // 4. Otherwise, show Landing Hero (Image 1)
  return <FirstRunHero />;
}

export default function HomePage() {
  return (
    <Suspense fallback={<div className="flex-1 bg-canvas" />}>
      <HomePageContent />
    </Suspense>
  );
}
