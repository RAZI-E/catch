"use client";

import type { ReactNode } from "react";
import { Search } from "lucide-react";
import { cn } from "@/lib/utils";

export type LibraryFilterType = "all" | "podcasts" | "high_virality" | "many_clips";

interface LibraryFiltersProps {
  currentFilter: LibraryFilterType;
  onFilterChange: (f: LibraryFilterType) => void;
  search: string;
  onSearchChange: (q: string) => void;
  centerAction?: ReactNode;
}

export function LibraryFilters({
  currentFilter,
  onFilterChange,
  search,
  onSearchChange,
  centerAction,
}: LibraryFiltersProps) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] items-center gap-3 pb-3 border-b border-line">
      <div className="flex items-center gap-1.5 overflow-x-auto">
        {(["all", "podcasts", "high_virality", "many_clips"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => onFilterChange(f)}
            className={cn(
              "px-3 py-1.5 text-12 font-medium rounded-lg transition-colors cursor-pointer select-none whitespace-nowrap",
              currentFilter === f
                ? "bg-primary-soft text-primary-strong dark:bg-primary dark:text-white font-semibold"
                : "bg-recessed text-text-2 dark:bg-panel dark:text-text-secondary hover:text-text hover:bg-hover"
            )}
          >
            {f === "all"
              ? "All videos"
              : f === "podcasts"
              ? "Podcasts"
              : f === "high_virality"
              ? "Top virality"
              : "10+ clips"}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-center">
        {centerAction}
      </div>

      <div className="relative w-full md:w-64 md:justify-self-end">
        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3 pointer-events-none" />
        <input
          type="text"
          value={search}
          onChange={(e) => onSearchChange(e.target.value)}
          placeholder="Filter library..."
          className="w-full h-8 pl-8 pr-7 text-12 bg-recessed text-text dark:bg-panel dark:text-text-primary rounded-lg border-0 focus:bg-card dark:focus:bg-panel focus:outline-none focus:ring-2 focus:ring-primary/55 focus:ring-offset-2 focus:ring-offset-canvas dark:focus:ring-offset-panel placeholder:text-text-3 font-sans transition-all"
        />
      </div>
    </div>
  );
}
