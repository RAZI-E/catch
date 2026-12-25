export default function LibraryLoading() {
  return (
    <div className="flex-1 overflow-y-auto p-6 bg-canvas text-left">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Skeleton Filter Bar */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-2 border-b border-line">
          <div className="flex items-center gap-2">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-7 w-20 rounded-md bg-panel border border-line animate-pulse" />
            ))}
          </div>
          <div className="h-8 w-64 rounded-md bg-panel border border-line animate-pulse" />
        </div>

        {/* Skeleton Cards Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-5">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
            <div
              key={i}
              className="border border-line rounded-xl overflow-hidden bg-panel flex flex-col shadow-xs"
            >
              <div className="aspect-video bg-canvas animate-pulse" />
              <div className="p-3 space-y-2">
                <div className="h-4 bg-raised rounded w-5/6 animate-pulse" />
                <div className="h-3 bg-raised rounded w-1/2 animate-pulse" />
                <div className="h-3 bg-raised rounded w-1/3 animate-pulse" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

