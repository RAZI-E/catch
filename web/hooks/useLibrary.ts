"use client";

import { useAppStore } from "@/lib/store";

export interface UseLibraryResult {
  status: "loading" | "ready" | "error";
  videos: ReturnType<typeof useAppStore>["recentVideos"];
  count: number;
  refetch: () => Promise<void>;
  error: string | null;
}

export function useLibrary(): UseLibraryResult {
  const {
    libraryStatus,
    libraryError,
    recentVideos,
    activeJobs,
    refreshRecentVideos,
  } = useAppStore();

  const runningCount = Object.values(activeJobs).filter((j) => j.status === "running").length;
  const count = recentVideos.length + runningCount;

  return {
    status: libraryStatus,
    videos: recentVideos,
    count,
    refetch: refreshRecentVideos,
    error: libraryError,
  };
}

