"use client";

import { CheckCircle2, Loader2, Download, X, Trash2 } from "lucide-react";

export interface ExportItem {
  id: string;
  title: string;
  range: string;
  kind: string;
  status: "queued" | "encoding" | "ready" | "error";
  progress: number;
  downloadUrl?: string;
  error?: string;
}

interface ExportDrawerProps {
  isOpen: boolean;
  items: ExportItem[];
  embedded?: boolean;
  onClose: () => void;
  onClear: () => void;
  onDeleteItem?: (item: ExportItem) => void;
}

export function ExportDrawer({ isOpen, items, embedded = false, onClose, onClear, onDeleteItem }: ExportDrawerProps) {
  if (!isOpen) return null;

  return (
    <div
      className={
        embedded
          ? "w-96 max-h-[420px] bg-raised border border-line rounded-xl shadow-2xl flex flex-col overflow-hidden text-left animate-in fade-in zoom-in-95 duration-150"
          : "absolute right-4 bottom-4 w-96 max-h-[380px] bg-raised border border-line rounded-xl shadow-2xl z-50 flex flex-col overflow-hidden text-left animate-in slide-in-from-bottom-2 duration-150"
      }
    >
      {/* Header */}
      <div className="h-10 px-3.5 border-b border-line bg-panel flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-13 font-semibold text-text">Export queue</span>
          <span className="text-12 tabular-nums text-text-muted">({items.length})</span>
        </div>

        <div className="flex items-center gap-1.5">
          {items.length > 0 && (
            <button
              type="button"
              onClick={onClear}
              className="text-12 text-text-muted hover:text-text px-1.5 py-0.5 rounded transition-colors cursor-pointer"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-text-muted hover:text-text rounded transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {items.length === 0 ? (
          <div className="py-8 text-center text-text-muted text-12">
            No exports in queue. Click &ldquo;Export clip&rdquo; to begin.
          </div>
        ) : (
          items.map((item) => (
            <div
              key={item.id}
              className="p-2.5 rounded-lg border border-line bg-panel flex flex-col gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <h4 className="text-13 font-medium text-text line-clamp-1">
                    {item.title}
                  </h4>
                  <div className="flex items-center gap-2 text-12 text-text-muted tabular-nums mt-0.5">
                    <span>{item.range}</span>
                    <span className="capitalize opacity-75">{item.kind}</span>
                  </div>
                </div>

                <div className="shrink-0">
                  {item.status === "encoding" && (
                    <Loader2 className="w-4 h-4 text-primary animate-spin" />
                  )}
                  {item.status === "ready" && (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  )}
                  {item.status === "error" && (
                    <span className="text-12 text-rose-400 font-medium">Failed</span>
                  )}
                </div>
              </div>

              {/* Progress Bar */}
              {item.status === "encoding" && (
                <div className="w-full h-1.5 rounded-full bg-canvas overflow-hidden">
                  <div
                    style={{ width: `${item.progress}%` }}
                    className="h-full bg-primary transition-all duration-200"
                  />
                </div>
              )}

              {/* Actions */}
              <div className="mt-1 flex items-center justify-between gap-2">
                {item.status === "ready" && item.downloadUrl ? (
                  <a
                    href={item.downloadUrl}
                    download
                    className="inline-flex items-center gap-1.5 text-12 font-semibold text-primary hover:underline cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Show file</span>
                  </a>
                ) : <span />}

                {onDeleteItem && (
                  <button
                    type="button"
                    onClick={() => onDeleteItem(item)}
                    title="Delete export file and send to Trash"
                    className="p-1 rounded text-text-muted hover:text-danger hover:bg-hover transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

