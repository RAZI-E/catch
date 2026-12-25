"use client";

import { Keyboard, X } from "lucide-react";

interface ShortcutsPopoverProps {
  isOpen: boolean;
  onClose: () => void;
}

export function ShortcutsPopover({ isOpen, onClose }: ShortcutsPopoverProps) {
  if (!isOpen) return null;

  const shortcuts = [
    { key: "Space", desc: "Play or pause video" },
    { key: "← / →", desc: "Seek 2s (Shift: 10s)" },
    { key: "Home / End", desc: "Seek to clip In / Out" },
    { key: "Wheel / Pinch", desc: "Zoom timeline in or out" },
    { key: "Swipe / Shift+Wheel", desc: "Pan timeline left or right" },
    { key: "+ / -", desc: "Zoom timeline" },
    { key: "0", desc: "Fit full video" },
    { key: "Z", desc: "Fit selected clip" },
    { key: "Double-click clip", desc: "Fit selected clip" },
    { key: "Double-click axis", desc: "Fit full video" },
    { key: "J / K", desc: "Select previous or next clip" },
    { key: "[ / ]", desc: "Increase clip length backward or forward" },
    { key: "Alt + ← / →", desc: "Slide / reposition clip window" },
    { key: "I / O", desc: "Set in or out point to playhead" },
    { key: "L", desc: "Toggle loop selection" },
    { key: "E", desc: "Export current clip" },
    { key: "F", desc: "Teach Catch" },
    { key: "/", desc: "Focus transcript search" },
  ];

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-canvas/60 backdrop-blur-[1px] flex items-center justify-center p-4 animate-in fade-in duration-100"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-card border border-line rounded-xl shadow-card overflow-hidden text-left"
      >
        <div className="h-11 px-4 border-b border-line bg-panel flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-primary" />
            <h3 className="text-13 font-semibold text-text">Keyboard shortcuts</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-text-muted hover:text-text rounded transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {shortcuts.map((s) => (
            <div key={s.key} className="flex items-center justify-between text-13">
              <span className="text-text-muted">{s.desc}</span>
              <kbd className="px-2 py-0.5 rounded bg-canvas border border-line text-text font-sans font-semibold text-12 shadow-xs">
                {s.key}
              </kbd>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

