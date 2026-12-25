"use client";

import { cn } from "@/lib/utils";

export function MomentCardSkeleton() {
  return (
    <div
      style={{ height: "132px" }}
      className={cn(
        "w-full rounded-xl p-3 bg-card dark:bg-raised shadow-card dark:shadow-[0_1px_2px_rgba(0,0,0,0.25)] flex flex-col justify-between select-none animate-pulse"
      )}
    >
      {/* Top row: 96x54 thumbnail + title & category lines */}
      <div className="flex items-start gap-3 w-full">
        {/* Thumbnail block shimmer */}
        <div className="w-[96px] h-[54px] rounded-lg bg-recessed shrink-0" />

        {/* Title and category shimmer lines */}
        <div className="flex-1 space-y-2 py-0.5">
          <div className="h-3 w-4/5 bg-recessed rounded" />
          <div className="h-2.5 w-1/2 bg-recessed/70 rounded" />
        </div>
      </div>

      {/* Hook quote shimmer line */}
      <div className="w-full">
        <div className="h-2.5 w-3/4 bg-recessed/70 rounded" />
      </div>

      {/* Bottom row shimmer */}
      <div className="h-7 flex items-center justify-between gap-3 w-full">
        <div className="h-2.5 w-20 bg-recessed/70 rounded" />
        <div className="h-1 flex-1 bg-recessed rounded-full" />
        <div className="h-4 w-24 bg-recessed/70 rounded" />
      </div>
    </div>
  );
}
