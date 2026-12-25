"use client";

import { Suspense, useEffect, useState, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Activity, Download, Loader2, LogOut, Settings, Sparkles } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Brand } from "@/components/shell/Brand";
import { UrlField } from "@/components/shell/UrlField";
import { ThemeToggleMenu } from "@/components/shell/ThemeToggleMenu";
import { WindowControls } from "@/components/shell/WindowControls";
import { ShortcutsPopover } from "@/components/shortcuts-popover";
import { SettingsModal } from "@/components/desktop/SettingsModal";
import { DoctorModal } from "@/components/desktop/DoctorModal";
import { ExportDrawer } from "@/components/export-drawer";
import { useAppStore } from "@/lib/store";
import { useLibrary } from "@/hooks/useLibrary";
import { cn } from "@/lib/utils";

function TopBarContent() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const view = searchParams.get("view");

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isDoctorOpen, setIsDoctorOpen] = useState(false);
  const [platform, setPlatform] = useState<string | null>(null);

  useEffect(() => {
    // Detect desktop platform for titlebar layout adjustments
    if ((window as any).catchDesktop?.getAppInfo) {
      (window as any).catchDesktop
        .getAppInfo()
        .then((info: any) => {
          if (info?.platform) {
            setPlatform(info.platform);
          }
        })
        .catch(() => {});
    }

    // Listen to native desktop menu events from Electron
    if ((window as any).catchDesktop?.onMenuAction) {
      const unsub = (window as any).catchDesktop.onMenuAction((action: string) => {
        if (action === "open-settings") setIsSettingsOpen(true);
        if (action === "check-setup") setIsDoctorOpen(true);
      });
      return unsub;
    }
  }, []);

  const {
    isShortcutsOpen,
    setIsShortcutsOpen,
    isTeachSidebarOpen,
    setIsTeachSidebarOpen,
    exportQueue,
    isExportQueueOpen,
    setIsExportQueueOpen,
    clearExportQueue,
    deleteExportItem,
  } = useAppStore();
  const { count } = useLibrary();
  const { user, logout } = useAuth();
  const teachButtonRef = useRef<HTMLButtonElement>(null);
  const exportsPopoverRef = useRef<HTMLDivElement>(null);

  const isStudioRoute = pathname.startsWith("/studio");
  const isCaptionsRoute = pathname.startsWith("/captions");
  const isLibraryExplicit = view === "library";
  const isLandingView = !isStudioRoute && !isCaptionsRoute && !isLibraryExplicit && count === 0;

  // Preserve active video & clip across Studio <-> Captions switches
  const pathStudioId = isStudioRoute
    ? pathname.replace(/^\/studio\/?/, "").replace(/\.html$/, "").trim()
    : "";
  const activeVideoId =
    searchParams.get("v") ||
    searchParams.get("video") ||
    (pathStudioId && pathStudioId !== "preview" ? pathStudioId : "");
  const activeClipId = searchParams.get("clip") || "";
  const activeStart = searchParams.get("start") || "";
  const activeEnd = searchParams.get("end") || "";

  const buildNavHref = (basePath: "/studio" | "/captions") => {
    const params = new URLSearchParams();
    if (activeVideoId) params.set("v", activeVideoId);
    if (activeClipId) params.set("clip", activeClipId);
    if (activeStart && activeEnd) {
      params.set("start", activeStart);
      params.set("end", activeEnd);
    }
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };

  const activeEncodingCount = exportQueue.filter((x) => x.status === "encoding" || x.status === "queued").length;

  useEffect(() => {
    if (!isExportQueueOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (exportsPopoverRef.current && !exportsPopoverRef.current.contains(e.target as Node)) {
        setIsExportQueueOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [isExportQueueOpen, setIsExportQueueOpen]);

  // Listen for focus return when Teach Catch sidebar closes via Escape
  useEffect(() => {
    const handleFocusReturn = () => {
      teachButtonRef.current?.focus();
    };
    window.addEventListener("catch:focus-teach-button", handleFocusReturn);
    return () => window.removeEventListener("catch:focus-teach-button", handleFocusReturn);
  }, []);

  // Global Navigation & Teach Catch Shortcuts
  useEffect(() => {
    let lastKey = "";
    let timer: NodeJS.Timeout | null = null;

    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      const isInput =
        activeTag === "input" ||
        activeTag === "textarea" ||
        (document.activeElement as HTMLElement)?.isContentEditable;
      if (isInput) return;

      const key = e.key.toLowerCase();

      // Shortcut: F toggles Teach Catch sidebar
      if (key === "f" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        setIsTeachSidebarOpen((prev) => !prev);
        return;
      }

      if (lastKey === "g") {
        if (key === "l") {
          e.preventDefault();
          router.push("/?view=library");
          lastKey = "";
          return;
        } else if (key === "s") {
          e.preventDefault();
          router.push(buildNavHref("/studio"));
          lastKey = "";
          return;
        } else if (key === "c") {
          e.preventDefault();
          router.push(buildNavHref("/captions"));
          lastKey = "";
          return;
        }
      }

      if (key === "g") {
        lastKey = "g";
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          lastKey = "";
        }, 1000);
      } else {
        lastKey = "";
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      if (timer) clearTimeout(timer);
    };
  }, [router]);

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('[style*="no-drag"]')) return;
    (window as any).catchWindow?.toggleMaximize?.();
  };

  return (
    <>
      <header
        onDoubleClick={handleHeaderDoubleClick}
        className={cn(
          "h-12 border-b border-line bg-canvas/80 backdrop-blur-[20px] flex items-center justify-between gap-2 sm:gap-4 z-40 shrink-0 relative select-none overflow-x-hidden",
          platform === "darwin"
            ? "pl-[78px] pr-4"
            : platform === "win32" || platform === "linux"
            ? "pl-4 pr-2"
            : "px-3 sm:px-4"
        )}
        style={{ WebkitAppRegion: platform ? "drag" : undefined } as React.CSSProperties}
      >
        {/* Left Side: Brand & Navigation */}
        <div
          className="flex items-center gap-2 sm:gap-6 shrink-0 min-w-0"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          <Brand />

          {/* App Navigation: Library, Studio & Captions Tabs */}
          <nav className="flex items-center gap-0.5 sm:gap-1">
            <Link
              href="/?view=library"
              className={cn(
                "px-2 sm:px-3 py-1 text-12 sm:text-13 font-medium rounded-lg border transition-all",
                !isStudioRoute && !isCaptionsRoute && (isLibraryExplicit || count > 0)
                  ? "bg-primary/12 text-primary border-primary/30 font-semibold shadow-xs"
                  : "border-transparent text-text-muted hover:text-text-primary hover:bg-hover/60"
              )}
            >
              Library
            </Link>
            <Link
              href={buildNavHref("/studio")}
              className={cn(
                "px-2 sm:px-3 py-1 text-12 sm:text-13 font-medium rounded-lg border transition-all",
                isStudioRoute
                  ? "bg-primary/12 text-primary border-primary/30 font-semibold shadow-xs"
                  : "border-transparent text-text-muted hover:text-text-primary hover:bg-hover/60"
              )}
            >
              Studio
            </Link>
            <Link
              href={buildNavHref("/captions")}
              className={cn(
                "px-2 sm:px-3 py-1 text-12 sm:text-13 font-medium rounded-lg border transition-all",
                isCaptionsRoute
                  ? "bg-primary/12 text-primary border-primary/30 font-semibold shadow-xs"
                  : "border-transparent text-text-muted hover:text-text-primary hover:bg-hover/60"
              )}
            >
              Captions
            </Link>
          </nav>
        </div>

        {/* Center: URL field (variant="bar") - shown in App View */}
        {!isLandingView && (
          <div
            className="hidden md:flex flex-1 max-w-[560px] mx-auto items-center justify-center"
            style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
          >
            <UrlField variant="bar" />
          </div>
        )}

        {/* Right Side Controls: Exports Popover + Teach Catch + Doctor + Theme + Settings + Window Controls */}
        <div
          className="flex items-center gap-1.5 shrink-0"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          {/* Compact TopBar Exports Queue Pill */}
          <div className="relative" ref={exportsPopoverRef}>
            <button
              id="exports-topbar-button"
              type="button"
              onClick={() => setIsExportQueueOpen((prev) => !prev)}
              aria-expanded={isExportQueueOpen}
              title="Export queue"
              className={cn(
                "h-7 px-2 rounded-md text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer",
                isExportQueueOpen || activeEncodingCount > 0
                  ? "bg-primary/15 text-primary border border-primary/30"
                  : "text-text-muted hover:text-text hover:bg-hover"
              )}
            >
              {activeEncodingCount > 0 ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">Exports{exportQueue.length > 0 ? ` (${exportQueue.length})` : ""}</span>
            </button>

            {isExportQueueOpen && (
              <div className="absolute right-0 top-9 z-50">
                <ExportDrawer
                  embedded
                  isOpen={isExportQueueOpen}
                  items={exportQueue}
                  onClose={() => setIsExportQueueOpen(false)}
                  onClear={clearExportQueue}
                  onDeleteItem={deleteExportItem}
                />
              </div>
            )}
          </div>

          {/* Teach Catch Button */}
          <button
            ref={teachButtonRef}
            id="teach-catch-topbar-button"
            type="button"
            onClick={() => setIsTeachSidebarOpen((prev) => !prev)}
            aria-expanded={isTeachSidebarOpen}
            aria-label="Teach Catch (Shortcut: F)"
            title="Teach Catch (F)"
            className={cn(
              "hidden sm:flex w-7 h-7 items-center justify-center rounded-md transition-colors cursor-pointer",
              isTeachSidebarOpen
                ? "bg-primary/15 text-primary border border-primary/30 shadow-xs"
                : "text-text-muted hover:text-text hover:bg-hover"
            )}
          >
            <Sparkles className="w-4 h-4" />
          </button>

          {/* Doctor Check Button */}
          <button
            id="doctor-topbar-button"
            type="button"
            onClick={() => setIsDoctorOpen(true)}
            aria-label="Check My Setup"
            title="Check My Setup (Doctor)"
            className={cn(
              "hidden sm:flex w-7 h-7 items-center justify-center rounded-md transition-colors cursor-pointer",
              isDoctorOpen
                ? "bg-primary/15 text-primary border border-primary/30 shadow-xs"
                : "text-text-muted hover:text-text hover:bg-hover"
            )}
          >
            <Activity className="w-4 h-4" />
          </button>

          <div className="hidden sm:block">
            <ThemeToggleMenu />
          </div>

          {/* Settings Button */}
          <button
            id="settings-topbar-button"
            type="button"
            onClick={() => setIsSettingsOpen(true)}
            aria-label="Open Settings"
            title="Settings"
            className={cn(
              "w-7 h-7 flex items-center justify-center rounded-md transition-colors cursor-pointer",
              isSettingsOpen
                ? "bg-primary/15 text-primary border border-primary/30 shadow-xs"
                : "text-text-muted hover:text-text hover:bg-hover"
            )}
          >
            <Settings className="w-4 h-4" />
          </button>

          {/* SaaS Account Controls */}
          {user ? (
            <div className="flex items-center gap-1.5 pl-1.5 ml-1 border-l border-line">
              <div
                title={`${user.name} (${user.email}) · ${user.plan} plan`}
                className="w-6 h-6 rounded-full bg-primary/20 border border-primary/35 text-primary text-[11px] font-semibold flex items-center justify-center shrink-0"
              >
                {(user.name || user.email || "U").slice(0, 1).toUpperCase()}
              </div>
              <span className="text-12 text-text-secondary hidden xl:inline max-w-[110px] truncate">
                {user.name}
              </span>
              <button
                type="button"
                onClick={async () => {
                  await logout();
                  router.push("/login");
                }}
                title="Sign out"
                aria-label="Sign out"
                className="w-7 h-7 flex items-center justify-center rounded-md text-text-muted hover:text-rose-400 hover:bg-hover transition-colors cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 pl-1.5 ml-1 border-l border-line">
              <Link
                href="/login"
                className="h-7 px-2.5 rounded-md border border-line bg-card hover:bg-card-hover text-text text-12 font-medium flex items-center transition-colors"
              >
                Sign in
              </Link>
              <Link
                href="/signup"
                className="h-7 px-2.5 rounded-md bg-primary hover:bg-primary-hover text-white text-12 font-semibold flex items-center transition-colors"
              >
                Sign up
              </Link>
            </div>
          )}

          <WindowControls />
        </div>
      </header>

      {/* Global Shortcuts Popover */}
      <ShortcutsPopover isOpen={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} />

      {/* Desktop Modals */}
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      <DoctorModal isOpen={isDoctorOpen} onClose={() => setIsDoctorOpen(false)} />
    </>
  );
}

export function TopBar() {
  return (
    <Suspense fallback={<header className="h-12 border-b border-line bg-canvas/80" />}>
      <TopBarContent />
    </Suspense>
  );
}
