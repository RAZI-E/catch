"use client";

import { Search } from "lucide-react";
import { cn } from "@/lib/utils";

export type LibraryFilterType = "all" | "podcasts" | "high_virality" | "many_clips";

interface LibraryFiltersProps {
  currentFilter: LibraryFilterType;
  onFilterChange: (f: LibraryFilterType) => void;
  search: string;
  onSearchChange: (q: string) => void;
}

export function LibraryFilters({
  currentFilter,
  onFilterChange,
  search,
  onSearchChange,
}: LibraryFiltersProps) {
  return (
    <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-2 border-b border-line">
      <div className="flex items-center gap-1.5 overflow-x-auto">
        {(["all", "podcasts", "high_virality", "many_clips"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => onFilterChange(f)}
            className={cn(
              "px-3 py-1.5 text-12 font-medium rounded-lg transition-colors cursor-pointer select-none",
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

      <div className="relative w-64">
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
