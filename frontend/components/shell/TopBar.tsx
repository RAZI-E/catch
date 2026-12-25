"use client";

import { Suspense, useEffect, useState, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Download, Loader2, Settings } from "lucide-react";
import { toast } from "sonner";
import { Brand } from "@/components/shell/Brand";
import { ThemeToggleMenu } from "@/components/shell/ThemeToggleMenu";
import { WindowControls } from "@/components/shell/WindowControls";
import { ShortcutsPopover } from "@/components/shortcuts-popover";
import { SettingsModal } from "@/components/desktop/SettingsModal";
import { ExportDrawer } from "@/components/export-drawer";
import { AccountMenu, type AuthUser } from "@/components/auth/AccountMenu";
import { CreditPill } from "@/components/billing/CreditPill";
import { PricingModal } from "@/components/billing/PricingModal";
import type { PlanTier } from "@/lib/billing/plans";
import { apiFetch, safeJson } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { useLibrary } from "@/hooks/useLibrary";
import { cn } from "@/lib/utils";

function TopBarContent() {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const view = searchParams.get("view");

  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isPricingOpen, setIsPricingOpen] = useState(false);
  const [entitlementTier, setEntitlementTier] = useState<PlanTier>("free");
  const [creditsRemaining, setCreditsRemaining] = useState<number>(90);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [loadingTier, setLoadingTier] = useState<PlanTier | null>(null);

  const handleSelectPlan = async (tier: PlanTier, billingInterval: "monthly" | "annual") => {
    if (tier === "free") {
      setIsPricingOpen(false);
      return;
    }
    if (loadingTier !== null) return;
    setLoadingTier(tier);
    try {
      const res = await apiFetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier,
          interval: billingInterval,
          ...(authUser?.email ? { email: authUser.email } : {}),
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.detail || `Checkout failed (HTTP ${res.status})`);
      }
      if (data?.checkout_url) {
        window.open(data.checkout_url, "_blank", "noopener,noreferrer");
        toast.success(`Opened Paddle Checkout for ${tier === "pro" ? "Pro" : "Studio"}`);
        setIsPricingOpen(false);
      } else {
        toast.error("No checkout URL returned by Paddle.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Could not start Paddle Checkout");
    } finally {
      setLoadingTier(null);
    }
  };

  useEffect(() => {
    const onOpenPricing = () => setIsPricingOpen(true);
    window.addEventListener("catch:open-pricing", onOpenPricing);
    return () => window.removeEventListener("catch:open-pricing", onOpenPricing);
  }, []);
  const [platform, setPlatform] = useState<string | null>(null);

  useEffect(() => {
    apiFetch("/api/entitlements/status")
      .then(async (res) => {
        if (!res.ok) return;
        const data = await safeJson(res);
        if (data?.tier) setEntitlementTier(data.tier as PlanTier);
        if (typeof data?.credits_remaining === "number") {
          setCreditsRemaining(data.credits_remaining);
        }
      })
      .catch(() => {});
  }, []);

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
      });
      return unsub;
    }
  }, []);

  const {
    isShortcutsOpen,
    setIsShortcutsOpen,
    exportQueue,
    isExportQueueOpen,
    setIsExportQueueOpen,
    clearExportQueue,
    deleteExportItem,
  } = useAppStore();
  const { count } = useLibrary();
  const exportsPopoverRef = useRef<HTMLDivElement>(null);

  const isStudioRoute = pathname.startsWith("/studio");
  const isLibraryExplicit = view === "library";
  const isLandingView = !isStudioRoute && !isLibraryExplicit && count === 0;

  // Preserve active video & clip on Studio navigation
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

  const buildNavHref = (basePath: "/studio") => {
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

  // Global Navigation Shortcuts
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

          {/* App Navigation: Library & Studio Tabs */}
          <nav className="flex items-center gap-0.5 sm:gap-1">
            <Link
              href="/?view=library"
              className={cn(
                "px-2 sm:px-3 py-1 text-12 sm:text-13 font-medium rounded-lg border transition-all",
                !isStudioRoute && (isLibraryExplicit || count > 0)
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
          </nav>
        </div>

        {/* Right Side Controls: Credit Pill + Theme + Settings + Window Controls */}
        <div
          className="flex items-center gap-1.5 shrink-0"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          {/* Compact TopBar Credit Pill */}
          <div className="hidden sm:flex">
            <CreditPill
              tier={entitlementTier}
              creditsRemaining={creditsRemaining}
              onClick={() => setIsPricingOpen(true)}
            />
          </div>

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

          {/* Google Account Login Icon */}
          <AccountMenu
            onUserChange={setAuthUser}
            tierLabel={entitlementTier === "free" ? "Starter" : entitlementTier === "pro" ? "Pro" : "Studio"}
            onOpenPricing={() => setIsPricingOpen(true)}
          />

          <WindowControls />
        </div>
      </header>

      {/* Global Shortcuts Popover */}
      <ShortcutsPopover isOpen={isShortcutsOpen} onClose={() => setIsShortcutsOpen(false)} />

      {/* Desktop Modals */}
      <SettingsModal isOpen={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} />
      <PricingModal
        isOpen={isPricingOpen}
        currentTier={entitlementTier}
        loadingTier={loadingTier}
        onClose={() => setIsPricingOpen(false)}
        onSelectPlan={handleSelectPlan}
      />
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
