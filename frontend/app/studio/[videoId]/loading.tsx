export default function StudioVideoLoading() {
  return (
    <div className="flex-1 w-full h-[calc(100vh-48px)] flex overflow-hidden bg-canvas">
      {/* Left skeleton: Moments List (340px) */}
      <aside className="w-[340px] shrink-0 border-r border-line bg-sidebar flex flex-col p-3 space-y-3">
        <div className="h-8 bg-panel rounded animate-pulse" />
        <div className="h-7 w-24 bg-panel rounded animate-pulse" />
        <div className="space-y-3 pt-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-28 bg-panel/60 border border-line rounded-lg p-3 space-y-2 animate-pulse">
              <div className="h-4 w-3/4 bg-raised rounded" />
              <div className="h-3 w-1/2 bg-raised rounded" />
              <div className="h-3 w-1/3 bg-raised rounded" />
            </div>
          ))}
        </div>
      </aside>

      {/* Right skeleton: Player + CatchStrip + Tabs */}
      <main className="flex-1 flex flex-col overflow-hidden">
        {/* Player Skeleton */}
        <div className="flex-1 min-h-[300px] bg-canvas flex items-center justify-center border-b border-line">
          <div className="w-16 h-16 rounded-full bg-panel animate-pulse" />
        </div>

        {/* CatchStrip Skeleton */}
        <div className="h-[72px] bg-sidebar border-b border-line animate-pulse" />

        {/* ClipBar Skeleton */}
        <div className="h-10 bg-panel border-b border-line animate-pulse" />

        {/* Transcript / Tabs Skeleton */}
        <div className="flex-1 bg-panel p-6 space-y-3">
          <div className="h-4 w-1/4 bg-raised rounded animate-pulse" />
          <div className="h-4 w-3/4 bg-raised rounded animate-pulse" />
          <div className="h-4 w-1/2 bg-raised rounded animate-pulse" />
        </div>
      </main>
    </div>
  );
}

