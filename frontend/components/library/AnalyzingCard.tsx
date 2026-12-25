"use client";

import Link from "next/link";
import { Loader2 } from "lucide-react";
import { ActiveJob } from "@/lib/store";

interface AnalyzingCardProps {
  job: ActiveJob;
}

export function AnalyzingCard({ job }: AnalyzingCardProps) {
  const currentStep = job.steps.find((s) => s.status === "running") || job.steps[0];
  const completedSteps = job.steps.filter((s) => s.status === "done").length;
  const progressPct = Math.max(10, Math.min(95, (completedSteps / job.steps.length) * 100));

  return (
    <Link
      href={`/studio?v=${encodeURIComponent(job.videoId)}`}
      prefetch={true}
      className="group flex flex-col cursor-pointer border-0 rounded-xl overflow-hidden bg-card hover:bg-card-hover shadow-card hover:shadow-card-hover transition-all duration-150 relative text-left select-none animate-in fade-in"
    >
      {/* Video preview or animated analyzing placeholder */}
      <div className="relative aspect-video bg-[#0e1015] flex flex-col items-center justify-center p-4 overflow-hidden rounded-t-xl">
        <img
          src={`https://i.ytimg.com/vi/${job.videoId}/hqdefault.jpg`}
          alt="Analyzing video"
          className="absolute inset-0 w-full h-full object-cover opacity-20 blur-[2px]"
        />

        <div className="relative z-10 flex flex-col items-center gap-2 text-center">
          <div className="w-9 h-9 rounded-full bg-primary-soft text-primary flex items-center justify-center shadow-md">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
          <span className="text-12 font-semibold text-white tracking-tight">Analyzing video...</span>
          <span className="text-11 text-white/70">{currentStep?.label || "Processing"}</span>
        </div>

        {/* Thin progress line at bottom of thumbnail */}
        <div className="absolute bottom-0 left-0 right-0 h-1 bg-recessed overflow-hidden">
          <div
            style={{ width: `${progressPct}%` }}
            className="h-full bg-primary transition-all duration-300"
          />
        </div>
      </div>

      {/* Card Body */}
      <div className="p-3 flex items-start justify-between gap-2 flex-1">
        <div className="min-w-0 flex-1">
          <h3 className="text-13 font-semibold text-text truncate">
            YouTube ID: {job.videoId}
          </h3>
          <p className="text-12 text-primary mt-1 flex items-center gap-1.5 font-medium">
            <span className="w-1.5 h-1.5 rounded-full bg-primary animate-ping" />
            <span>Finding viral moments</span>
          </p>
        </div>
      </div>
    </Link>
  );
}
