"use client";

import Link from "next/link";
import { CheckCircle2, ArrowRight } from "lucide-react";

export default function WelcomePage() {
  return (
    <main className="flex-1 flex items-center justify-center bg-canvas text-text px-5 py-16">
      <div className="w-full max-w-md rounded-[24px] border border-line dark:border-white/[0.10] bg-card dark:bg-[#14161E]/95 p-8 text-center shadow-[0_24px_60px_rgba(0,0,0,0.12)] dark:shadow-[0_24px_80px_rgba(0,0,0,0.55)]">
        <div className="w-14 h-14 mx-auto rounded-full bg-emerald-500/15 text-emerald-500 dark:text-emerald-400 flex items-center justify-center mb-5">
          <CheckCircle2 className="w-8 h-8" strokeWidth={1.85} />
        </div>

        <h1 className="text-[26px] font-semibold tracking-[-0.03em] text-text">
          Welcome to Catch Studio
        </h1>
        <p className="text-[14px] text-text-secondary mt-2.5 leading-relaxed">
          Your subscription is confirmed. You&apos;re ready to upload videos, find viral moments, and export clean clips.
        </p>

        <div className="mt-7 flex flex-col gap-2.5">
          <Link
            href="/studio"
            className="h-11 px-6 rounded-full bg-primary hover:bg-primary-hover text-white text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 transition-colors shadow-[0_6px_20px_rgba(109,74,255,0.35)]"
          >
            <span>Open Catch Studio</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
          <Link
            href="/?view=library"
            className="h-10 px-6 rounded-full bg-recessed hover:bg-hover dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-text text-[13px] font-medium inline-flex items-center justify-center transition-colors"
          >
            Go to Library
          </Link>
        </div>
      </div>
    </main>
  );
}
