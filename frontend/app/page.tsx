"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useLibrary } from "@/hooks/useLibrary";
import { FirstRunHero } from "@/components/home/FirstRunHero";
import { LibraryGrid } from "@/components/library/LibraryGrid";
import LibraryLoading from "@/app/loading";

function HomePageContent() {
  const searchParams = useSearchParams();
  const view = searchParams.get("view");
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
