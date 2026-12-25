"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { LogOut, Sparkles, X, Zap } from "lucide-react";
import { toast } from "sonner";
import { PricingModal } from "@/components/billing/PricingModal";
import { getPaddleInstance } from "@/lib/paddle/client";
import { apiFetch, getApiUrl, safeJson } from "@/lib/api";
import { PLANS, type PlanTier } from "@/lib/billing/plans";
import { cn } from "@/lib/utils";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  picture?: string;
}

const AUTH_TOKEN_KEY = "catch_auth_token";
const CREDITS_USED_PREFIX = "catch_credits_used_";

export function getStoredAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

function clearStoredAuthToken(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {}
}

function readLocalCreditsUsed(email: string): number {
  if (typeof window === "undefined" || !email) return 0;
  try {
    const raw = localStorage.getItem(`${CREDITS_USED_PREFIX}${email.toLowerCase()}`);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function writeLocalCreditsUsed(email: string, used: number): void {
  if (typeof window === "undefined" || !email) return;
  try {
    localStorage.setItem(
      `${CREDITS_USED_PREFIX}${email.toLowerCase()}`,
      String(Math.max(0, Math.floor(used)))
    );
  } catch {}
}

export function GoogleLogo({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

interface AuthContextType {
  user: AuthUser | null;
  isAuthLoading: boolean;
  entitlementTier: PlanTier;
  creditsTotal: number;
  creditsUsed: number;
  creditsRemaining: number;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  openAccountModal: () => void;
  closeAccountModal: () => void;
  openPricingModal: () => void;
  closePricingModal: () => void;
  signOut: () => Promise<void>;
  refreshEntitlements: () => Promise<void>;
  requireCreditsOrOpenPricing: (neededMinutes?: number) => boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

const PUBLIC_PATHS = ["/pricing", "/welcome", "/download"];

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [mounted, setMounted] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [isPricingOpen, setIsPricingOpen] = useState(false);
  const [isRedirecting, setIsRedirecting] = useState(false);

  const [entitlementTier, setEntitlementTier] = useState<PlanTier>("free");
  const [creditsTotal, setCreditsTotal] = useState<number>(PLANS.free.credits);
  const [creditsUsed, setCreditsUsed] = useState<number>(0);
  const [loadingTier, setLoadingTier] = useState<PlanTier | null>(null);

  const creditsRemaining = Math.max(0, creditsTotal - creditsUsed);

  useEffect(() => {
    setMounted(true);
  }, []);

  const refreshEntitlements = useCallback(async (emailOverride?: string) => {
    try {
      const token = getStoredAuthToken();
      const res = await apiFetch("/api/entitlements/status", {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) return;
      const data = await safeJson(res);
      const nextTier: PlanTier =
        data?.tier === "pro" || data?.tier === "studio" || data?.tier === "starter"
          ? data.tier
          : "free";
      const planTotal =
        typeof data?.credits_remaining === "number" && nextTier !== "free"
          ? Math.max(data.credits_remaining, PLANS[nextTier]?.credits ?? 90)
          : PLANS[nextTier]?.credits ?? 90;
      setEntitlementTier(nextTier);
      setCreditsTotal(planTotal);
      const activeEmail = emailOverride || user?.email;
      if (activeEmail) {
        setCreditsUsed(readLocalCreditsUsed(activeEmail));
      }
    } catch {}
  }, [user?.email]);

  const loadSession = useCallback(
    async (token?: string | null) => {
      const activeToken = token ?? getStoredAuthToken();
      if (!activeToken) {
        setUser(null);
        setIsAuthLoading(false);
        return;
      }
      try {
        const res = await apiFetch("/api/auth/me", {
          headers: { Authorization: `Bearer ${activeToken}` },
        });
        if (!res.ok) {
          clearStoredAuthToken();
          setUser(null);
          return;
        }
        const data = await safeJson(res);
        if (data?.authenticated && data?.user) {
          const authUser = data.user as AuthUser;
          setUser(authUser);
          setCreditsUsed(readLocalCreditsUsed(authUser.email));
          await refreshEntitlements(authUser.email);
        } else {
          clearStoredAuthToken();
          setUser(null);
        }
      } catch {
        // Keep session loading quiet on transient network errors
      } finally {
        setIsAuthLoading(false);
      }
    },
    [refreshEntitlements]
  );

  // Capture ?auth_token=... or ?auth_error=... from Google OAuth redirect
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const token = url.searchParams.get("auth_token");
    const authErr = url.searchParams.get("auth_error");

    if (token) {
      try {
        localStorage.setItem(AUTH_TOKEN_KEY, token);
      } catch {}
      url.searchParams.delete("auth_token");
      window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      void loadSession(token);
      toast.success("Signed in with Google");
    } else if (authErr) {
      url.searchParams.delete("auth_error");
      window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      toast.error(
        authErr === "not_configured"
          ? "Google login is not configured on the server yet."
          : "Google sign-in was cancelled or failed. Please try again."
      );
      void loadSession();
    } else {
      void loadSession();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for credit deduction events emitted when video analysis finishes
  useEffect(() => {
    const onCreditsUsed = (e: Event) => {
      const detail = (e as CustomEvent<{ minutes?: number }>).detail;
      const mins = Math.max(1, Math.ceil(Number(detail?.minutes || 0)));
      if (!user?.email || !Number.isFinite(mins) || mins <= 0) return;
      setCreditsUsed((prev) => {
        const next = prev + mins;
        writeLocalCreditsUsed(user.email, next);
        if (creditsTotal - next <= 0) {
          toast.error("You're out of credits! Upgrade to keep finding viral clips.");
          setIsPricingOpen(true);
        }
        return next;
      });
    };
    const onOpenPricing = () => setIsPricingOpen(true);
    window.addEventListener("catch:credits-used", onCreditsUsed);
    window.addEventListener("catch:open-pricing", onOpenPricing);
    return () => {
      window.removeEventListener("catch:credits-used", onCreditsUsed);
      window.removeEventListener("catch:open-pricing", onOpenPricing);
    };
  }, [user?.email, creditsTotal]);

  const requireCreditsOrOpenPricing = useCallback(
    (neededMinutes = 1): boolean => {
      if (!user) {
        setIsAuthModalOpen(true);
        return false;
      }
      if (creditsRemaining < Math.max(1, neededMinutes)) {
        toast.error("You're out of credits! Choose a plan to continue.");
        setIsPricingOpen(true);
        return false;
      }
      return true;
    },
    [user, creditsRemaining]
  );

  const handleGoogleSignIn = () => {
    if (typeof window === "undefined" || isRedirecting) return;
    setIsRedirecting(true);
    const redirectTo = window.location.href.split("#")[0];
    window.location.href = getApiUrl(
      `/api/auth/google/start?redirect_to=${encodeURIComponent(redirectTo)}`
    );
  };

  const signOut = useCallback(async () => {
    setIsAccountModalOpen(false);
    const token = getStoredAuthToken();
    clearStoredAuthToken();
    setUser(null);
    setCreditsUsed(0);
    try {
      await apiFetch("/api/auth/logout", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    } catch {}
    toast.success("Signed out");
  }, []);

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
          ...(user?.email ? { email: user.email } : {}),
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.detail || `Checkout failed (HTTP ${res.status})`);
      }

      const txId = data?.transaction_id as string | undefined;
      const checkoutUrl = data?.checkout_url as string | undefined;

      // Always open Paddle Checkout overlay RIGHT HERE on the same page (no duplicate /pricing redirect!)
      if (txId) {
        const clientToken = process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN?.trim();
        const envFromServer =
          data?.environment === "production" ? "production" : "sandbox";
        if (!clientToken) {
          throw new Error(
            "NEXT_PUBLIC_PADDLE_CLIENT_TOKEN is missing from this Vercel build. Add it under Settings -> Environment Variables (check Production) and redeploy."
          );
        }
        const paddle = await getPaddleInstance(envFromServer);
        setIsPricingOpen(false);
        paddle.Checkout.open({
          transactionId: txId,
          settings: {
            displayMode: "overlay",
            variant: "one-page",
            successUrl:
              typeof window !== "undefined"
                ? `${window.location.origin}/welcome`
                : "/welcome",
          },
        });
        return;
      }

      if (checkoutUrl && !checkoutUrl.includes("/pricing?_ptxn=")) {
        window.location.href = checkoutUrl;
        return;
      }

      throw new Error("No checkout transaction returned by Paddle.");
    } catch (err: any) {
      toast.error(err?.message || "Could not start Paddle Checkout");
    } finally {
      setLoadingTier(null);
    }
  };

  // Close dialogs on Escape
  useEffect(() => {
    if (!isAccountModalOpen && !isAuthModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsAccountModalOpen(false);
        setIsAuthModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isAccountModalOpen, isAuthModalOpen]);

  const isPublicPath = PUBLIC_PATHS.some((p) => pathname?.startsWith(p));
  const mustShowLoginGate = mounted && !isAuthLoading && !user && !isPublicPath;
  const usagePct = creditsTotal > 0 ? Math.min(100, Math.round((creditsUsed / creditsTotal) * 100)) : 0;
  const initial = (user?.name || user?.email || "U").charAt(0).toUpperCase();
  const tierName =
    entitlementTier === "free"
      ? "Starter"
      : entitlementTier === "pro"
      ? "Pro"
      : entitlementTier === "studio"
      ? "Studio"
      : "Starter";

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthLoading,
        entitlementTier,
        creditsTotal,
        creditsUsed,
        creditsRemaining,
        openAuthModal: () => setIsAuthModalOpen(true),
        closeAuthModal: () => setIsAuthModalOpen(false),
        openAccountModal: () => setIsAccountModalOpen(true),
        closeAccountModal: () => setIsAccountModalOpen(false),
        openPricingModal: () => setIsPricingOpen(true),
        closePricingModal: () => setIsPricingOpen(false),
        signOut,
        refreshEntitlements,
        requireCreditsOrOpenPricing,
      }}
    >
      {children}

      {/* Mandatory Google Login Gate OR On-Demand Sign-In Modal — ALWAYS rendered via Portal on main screen */}
      {mounted &&
        (mustShowLoginGate || isAuthModalOpen) &&
        createPortal(
          <div
            style={{ zIndex: 9999 }}
            className="fixed inset-0 flex items-center justify-center bg-black/70 backdrop-blur-2xl p-5 animate-in fade-in duration-150 select-none"
            onClick={() => {
              if (!mustShowLoginGate) setIsAuthModalOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Sign in to Catch Studio"
              onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 400 }}
              className="relative rounded-[28px] bg-panel dark:bg-[#13151D] border border-line dark:border-white/[0.12] shadow-[0_30px_90px_rgba(0,0,0,0.5)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_32px_100px_rgba(0,0,0,0.75)] px-8 pt-9 pb-8 text-center"
            >
              {!mustShowLoginGate && (
                <button
                  type="button"
                  onClick={() => setIsAuthModalOpen(false)}
                  aria-label="Close sign in"
                  className="absolute right-4 top-4 w-8 h-8 rounded-full bg-recessed hover:bg-hover dark:bg-white/[0.08] dark:hover:bg-white/[0.14] flex items-center justify-center text-text-secondary hover:text-text transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}

              <div className="w-14 h-14 mx-auto rounded-2xl bg-primary/12 border border-primary/25 shadow-[0_8px_24px_rgba(109,74,255,0.22)] flex items-center justify-center mb-5">
                <img src="/clip.png" alt="Catch Studio" className="w-8 h-8 object-contain" />
              </div>

              <h2 className="text-[24px] font-semibold tracking-[-0.03em] text-text leading-tight">
                Welcome to Catch Studio
              </h2>
              <p className="text-[13.5px] text-text-secondary mt-2.5 leading-relaxed max-w-[300px] mx-auto">
                Sign in with Google to find viral clips and track your credits.
              </p>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={isRedirecting}
                className="mt-7 w-full h-12 px-5 rounded-full bg-white hover:bg-neutral-50 active:scale-[0.99] text-[#1F1F1F] border border-black/10 shadow-[0_4px_16px_rgba(0,0,0,0.18)] font-semibold text-[14px] inline-flex items-center justify-center gap-3 transition-all cursor-pointer disabled:opacity-60"
              >
                <GoogleLogo className="w-[18px] h-[18px] shrink-0" />
                <span>{isRedirecting ? "Redirecting to Google…" : "Continue with Google"}</span>
              </button>

              <div className="mt-6 pt-5 border-t border-line dark:border-white/[0.07] flex items-center justify-center gap-2 text-[11.5px] text-text-tertiary">
                <Sparkles className="w-3.5 h-3.5 text-primary" />
                <span>90 free minutes included · No credit card required</span>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Centered Account Dialog Box — ALWAYS rendered via Portal on main screen */}
      {mounted &&
        user &&
        isAccountModalOpen &&
        createPortal(
          <div
            style={{ zIndex: 9998 }}
            className="fixed inset-0 flex items-center justify-center bg-black/65 backdrop-blur-xl p-5 animate-in fade-in duration-150 select-none"
            onClick={() => setIsAccountModalOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Account and usage"
              onClick={(e) => e.stopPropagation()}
              style={{ width: "100%", maxWidth: 420 }}
              className="relative rounded-[28px] bg-panel dark:bg-[#13151D] border border-line dark:border-white/[0.12] shadow-[0_30px_90px_rgba(0,0,0,0.45)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_32px_100px_rgba(0,0,0,0.75)] p-6 text-left"
            >
              <button
                type="button"
                onClick={() => setIsAccountModalOpen(false)}
                aria-label="Close account"
                className="absolute right-5 top-5 w-8 h-8 rounded-full bg-recessed hover:bg-hover dark:bg-white/[0.08] dark:hover:bg-white/[0.14] flex items-center justify-center text-text-secondary hover:text-text transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>

              {/* Profile Header */}
              <div className="flex items-center gap-3.5 pr-10">
                <div className="w-12 h-12 rounded-full overflow-hidden bg-gradient-to-br from-primary to-indigo-500 text-white ring-2 ring-primary/30 flex items-center justify-center font-semibold text-[18px] shrink-0 shadow-sm">
                  {user.picture ? (
                    <img
                      src={user.picture}
                      alt={user.name || "Account"}
                      className="w-full h-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    initial
                  )}
                </div>
                <div className="min-w-0">
                  <h3 className="text-[16px] font-semibold tracking-[-0.015em] text-text truncate">
                    {user.name || "Catch User"}
                  </h3>
                  <p className="text-[12.5px] text-text-tertiary truncate mt-0.5">{user.email}</p>
                </div>
              </div>

              {/* Usage / Credits Card */}
              <div className="mt-5 rounded-2xl border border-line dark:border-white/[0.08] bg-recessed/70 dark:bg-white/[0.04] p-4">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-text-secondary inline-flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-primary" />
                    <span>Current Plan</span>
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-primary/15 text-primary text-[11px] font-semibold">
                    {tierName}
                  </span>
                </div>

                <div className="mt-3.5 flex items-baseline justify-between">
                  <div className="flex items-baseline gap-1.5">
                    <span className="text-[30px] font-semibold tracking-[-0.03em] text-text tabular-nums leading-none">
                      {creditsRemaining}
                    </span>
                    <span className="text-[13px] font-medium text-text-secondary">min left</span>
                  </div>
                  <span className="text-[11.5px] text-text-tertiary tabular-nums">
                    {creditsUsed} / {creditsTotal} used
                  </span>
                </div>

                <div className="mt-3 h-2 w-full rounded-full bg-black/10 dark:bg-white/10 overflow-hidden">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all duration-300",
                      creditsRemaining <= 10 ? "bg-amber-500" : "bg-primary"
                    )}
                    style={{ width: `${usagePct}%` }}
                  />
                </div>
              </div>

              {/* Actions */}
              <div className="mt-5 flex flex-col gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setIsAccountModalOpen(false);
                    setIsPricingOpen(true);
                  }}
                  className="w-full h-11 rounded-full bg-primary hover:bg-primary-hover text-white text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 transition-all cursor-pointer shadow-[0_6px_20px_rgba(109,74,255,0.35)]"
                >
                  <Sparkles className="w-4 h-4" />
                  <span>{entitlementTier === "free" ? "Upgrade Plan" : "Manage Plan & Credits"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="w-full h-10 rounded-full bg-recessed hover:bg-hover dark:bg-white/[0.06] dark:hover:bg-white/[0.11] text-danger text-[13px] font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign out</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Global Pricing Modal — ALWAYS rendered via Portal on main screen */}
      {mounted &&
        isPricingOpen &&
        createPortal(
          <PricingModal
            isOpen={isPricingOpen}
            currentTier={entitlementTier}
            loadingTier={loadingTier}
            onClose={() => setIsPricingOpen(false)}
            onSelectPlan={handleSelectPlan}
          />,
          document.body
        )}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return ctx;
}
