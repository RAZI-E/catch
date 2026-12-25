"use client";

import { useEffect, useRef, useState } from "react";
import { LogOut, User, X } from "lucide-react";
import { toast } from "sonner";
import { apiFetch, getApiUrl, safeJson } from "@/lib/api";
import { cn } from "@/lib/utils";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  picture?: string;
}

const AUTH_TOKEN_KEY = "catch_auth_token";

export function getStoredAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function clearStoredAuthToken(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch {}
}

function GoogleLogo({ className = "w-4 h-4" }: { className?: string }) {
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

interface AccountMenuProps {
  onUserChange?: (user: AuthUser | null) => void;
  tierLabel?: string;
  onOpenPricing?: () => void;
}

export function AccountMenu({
  onUserChange,
  tierLabel,
  onOpenPricing,
}: AccountMenuProps) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isPopoverOpen, setIsPopoverOpen] = useState(false);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  const loadSession = async (token?: string | null) => {
    const activeToken = token ?? getStoredAuthToken();
    if (!activeToken) {
      setUser(null);
      onUserChange?.(null);
      return;
    }
    try {
      const res = await apiFetch("/api/auth/me", {
        headers: { Authorization: `Bearer ${activeToken}` },
      });
      if (!res.ok) {
        clearStoredAuthToken();
        setUser(null);
        onUserChange?.(null);
        return;
      }
      const data = await safeJson(res);
      if (data?.authenticated && data?.user) {
        setUser(data.user as AuthUser);
        onUserChange?.(data.user as AuthUser);
      } else {
        clearStoredAuthToken();
        setUser(null);
        onUserChange?.(null);
      }
    } catch {
      // Keep quiet on transient network errors
    }
  };

  // Capture ?auth_token=... or ?auth_error=... after Google OAuth redirect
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
      toast.error(authErr === "not_configured" ? "Google login is not configured yet on the server." : "Google sign-in failed. Please try again.");
    } else {
      void loadSession();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsModalOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isModalOpen]);

  useEffect(() => {
    if (!isPopoverOpen) return;
    const onClickOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsPopoverOpen(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, [isPopoverOpen]);

  const handleGoogleSignIn = () => {
    if (typeof window === "undefined" || isRedirecting) return;
    setIsRedirecting(true);
    const redirectTo = window.location.href.split("#")[0];
    const startUrl = getApiUrl(
      `/api/auth/google/start?redirect_to=${encodeURIComponent(redirectTo)}`
    );
    window.location.href = startUrl;
  };

  const handleSignOut = async () => {
    setIsPopoverOpen(false);
    const token = getStoredAuthToken();
    clearStoredAuthToken();
    setUser(null);
    onUserChange?.(null);
    try {
      await apiFetch("/api/auth/logout", {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
    } catch {}
    toast.success("Signed out");
  };

  const initial = (user?.name || user?.email || "U").charAt(0).toUpperCase();

  return (
    <>
      <div ref={popoverRef} className="relative">
        <button
          id="account-topbar-button"
          type="button"
          onClick={() => {
            if (user) {
              setIsPopoverOpen((v) => !v);
            } else {
              setIsModalOpen(true);
            }
          }}
          aria-label={user ? `Account (${user.email})` : "Sign in with Google"}
          title={user ? user.email : "Sign in with Google"}
          className={cn(
            "w-7 h-7 rounded-full flex items-center justify-center transition-all cursor-pointer overflow-hidden shrink-0",
            user
              ? "ring-1 ring-primary/40 hover:ring-primary bg-primary/15 text-primary text-[12px] font-semibold"
              : "text-text-muted hover:text-text hover:bg-hover"
          )}
        >
          {user?.picture ? (
            <img
              src={user.picture}
              alt={user.name || "Account"}
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
          ) : user ? (
            <span>{initial}</span>
          ) : (
            <User className="w-4 h-4" />
          )}
        </button>

        {/* Signed-in Account Popover */}
        {user && isPopoverOpen && (
          <div className="absolute right-0 mt-2 w-64 rounded-2xl border border-line dark:border-white/[0.1] bg-panel dark:bg-[#14161E]/95 backdrop-blur-xl shadow-[0_18px_50px_rgba(0,0,0,0.28)] p-3 z-50 animate-in fade-in duration-100">
            <div className="flex items-center gap-2.5 pb-2.5 border-b border-line dark:border-white/[0.08]">
              <div className="w-9 h-9 rounded-full overflow-hidden bg-primary/15 text-primary flex items-center justify-center font-semibold text-[14px] shrink-0">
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
                <p className="text-[13px] font-semibold text-text truncate">
                  {user.name || "Catch User"}
                </p>
                <p className="text-[11.5px] text-text-tertiary truncate">{user.email}</p>
              </div>
            </div>

            {tierLabel && onOpenPricing && (
              <button
                type="button"
                onClick={() => {
                  setIsPopoverOpen(false);
                  onOpenPricing();
                }}
                className="mt-2 w-full h-8 px-2.5 rounded-lg text-[12px] font-medium text-text-secondary hover:text-text hover:bg-hover flex items-center justify-between transition-colors cursor-pointer"
              >
                <span>Plan</span>
                <span className="text-primary font-semibold">{tierLabel}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleSignOut}
              className="mt-1 w-full h-8 px-2.5 rounded-lg text-[12.5px] font-medium text-danger hover:bg-danger/10 flex items-center gap-2 transition-colors cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Sign out</span>
            </button>
          </div>
        )}
      </div>

      {/* Google-Only Login Modal */}
      {isModalOpen && (
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/60 backdrop-blur-xl p-4 animate-in fade-in duration-150 select-none"
          onClick={() => setIsModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Sign in to Catch Studio"
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-[380px] rounded-[24px] bg-panel dark:bg-[#14161E]/95 backdrop-blur-2xl border border-line dark:border-white/[0.11] shadow-[0_32px_80px_rgba(0,0,0,0.3)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_32px_90px_rgba(0,0,0,0.68)] p-7 text-center"
          >
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              aria-label="Close sign in"
              className="absolute right-4 top-4 w-7 h-7 rounded-full bg-recessed hover:bg-hover dark:bg-white/[0.07] dark:hover:bg-white/[0.13] flex items-center justify-center text-text-secondary hover:text-text transition-colors cursor-pointer"
            >
              <X className="w-3.5 h-3.5" strokeWidth={2} />
            </button>

            <div className="w-12 h-12 mx-auto rounded-2xl bg-primary/12 border border-primary/20 flex items-center justify-center mb-4">
              <img
                src="/clip.png"
                alt="Catch Studio"
                className="w-7 h-7 object-contain"
              />
            </div>

            <h2 className="text-[21px] font-semibold tracking-[-0.025em] text-text">
              Sign in to Catch Studio
            </h2>
            <p className="text-[13px] text-text-secondary mt-1.5 leading-relaxed">
              Continue with your Google account to manage your plan and credits.
            </p>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={isRedirecting}
              className="mt-6 w-full h-11 px-4 rounded-full bg-white hover:bg-neutral-50 text-[#1F1F1F] border border-black/15 shadow-xs font-medium text-[14px] inline-flex items-center justify-center gap-2.5 transition-all cursor-pointer disabled:opacity-60"
            >
              <GoogleLogo className="w-[18px] h-[18px] shrink-0" />
              <span>{isRedirecting ? "Redirecting to Google…" : "Continue with Google"}</span>
            </button>

            <p className="mt-5 text-[11px] text-text-tertiary">
              Google sign-in only · No passwords to remember
            </p>
          </div>
        </div>
      )}
    </>
  );
}
