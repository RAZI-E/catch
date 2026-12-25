"use client";

import React, { useEffect, useState } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { cn } from "@/lib/utils";

interface WindowState {
  maximized: boolean;
  fullscreen: boolean;
  focused: boolean;
}

export function WindowControls() {
  const [isElectron, setIsElectron] = useState(false);
  const [platform, setPlatform] = useState<string | null>(null);
  const [state, setState] = useState<WindowState>({
    maximized: false,
    fullscreen: false,
    focused: true,
  });

  useEffect(() => {
    const winAPI = (window as any).catchWindow;
    if (!winAPI) return;

    const plat = winAPI.platform;
    setPlatform(plat);

    // Only render on Windows and Linux in Electron
    if (plat === "win32" || plat === "linux") {
      setIsElectron(true);
      winAPI.getState?.().then((initial: WindowState) => {
        if (initial) setState(initial);
      }).catch(() => {});

      const cleanup = winAPI.onState?.((nextState: WindowState) => {
        setState(nextState);
      });
      return cleanup;
    }
  }, []);

  if (!isElectron || state.fullscreen) {
    return null;
  }

  const handleMinimize = () => {
    (window as any).catchWindow?.minimize?.();
  };

  const handleToggleMaximize = () => {
    (window as any).catchWindow?.toggleMaximize?.();
  };

  const handleClose = () => {
    (window as any).catchWindow?.close?.();
  };

  const btnBase =
    "w-10 h-7 rounded-[6px] flex items-center justify-center transition-colors cursor-pointer select-none text-text-2 hover:text-text hover:bg-[rgba(23,26,33,0.07)] active:bg-[rgba(23,26,33,0.12)] dark:hover:bg-white/[0.08] dark:active:bg-white/[0.12]";

  return (
    <Tooltip.Provider delayDuration={600}>
      <div
        className={cn(
          "flex items-center gap-[2px] transition-opacity duration-150",
          !state.focused && "opacity-45"
        )}
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        {/* Minimize Button */}
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={handleMinimize}
              aria-label="Minimize"
              className={btnBase}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <line x1="1" y1="5" x2="9" y2="5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
              </svg>
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              side="bottom"
              sideOffset={4}
              className="z-50 px-2 py-1 text-11 rounded bg-[#1F232C] text-white shadow-md animate-in fade-in-50"
            >
              Minimize
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>

        {/* Maximize / Restore Button */}
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={handleToggleMaximize}
              aria-label={state.maximized ? "Restore" : "Maximize"}
              className={btnBase}
            >
              {state.maximized ? (
                // Restore icon (overlapping squares)
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <rect x="3" y="1" width="6" height="6" rx="1" stroke="currentColor" strokeWidth="1" />
                  <path d="M1 3.5 V8 A 1 1 0 0 0 2 9 H6.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                // Maximize icon (rounded square)
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                  <rect x="1" y="1" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1" />
                </svg>
              )}
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              side="bottom"
              sideOffset={4}
              className="z-50 px-2 py-1 text-11 rounded bg-[#1F232C] text-white shadow-md animate-in fade-in-50"
            >
              {state.maximized ? "Restore" : "Maximize"}
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>

        {/* Close Button */}
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type="button"
              onClick={handleClose}
              aria-label="Close"
              className={cn(
                "w-10 h-7 rounded-[6px] flex items-center justify-center transition-colors cursor-pointer select-none text-text-2 hover:text-white hover:bg-[#E5484D] active:bg-[#CF3D42]"
              )}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <line x1="1.5" y1="1.5" x2="8.5" y2="8.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
                <line x1="8.5" y1="1.5" x2="1.5" y2="8.5" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
              </svg>
            </button>
          </Tooltip.Trigger>
          <Tooltip.Portal>
            <Tooltip.Content
              side="bottom"
              sideOffset={4}
              className="z-50 px-2 py-1 text-11 rounded bg-[#1F232C] text-white shadow-md animate-in fade-in-50"
            >
              Close
            </Tooltip.Content>
          </Tooltip.Portal>
        </Tooltip.Root>
      </div>
    </Tooltip.Provider>
  );
}
