"use client";

import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { apiFetch, safeJson } from "@/lib/api";

export interface SaasUser {
  id: string;
  email: string;
  name: string;
  plan: string;
  created_at?: string | null;
}

interface AuthContextValue {
  user: SaasUser | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  signup: (email: string, password: string, name?: string) => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const TOKEN_KEY = "catch_saas_token";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<SaasUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const res = await apiFetch("/api/auth/me");
      if (res.ok) {
        const data = await safeJson<{ user: SaasUser }>(res);
        setUser(data.user || null);
      } else {
        setUser(null);
        if (res.status === 401 && typeof window !== "undefined") {
          window.localStorage.removeItem(TOKEN_KEY);
        }
      }
    } catch {
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  const login = useCallback(async (email: string, password: string) => {
    try {
      const res = await apiFetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        return { ok: false, error: data?.detail || "Invalid email or password." };
      }
      if (data?.token && typeof window !== "undefined") {
        window.localStorage.setItem(TOKEN_KEY, data.token);
      }
      setUser(data.user);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to sign in." };
    }
  }, []);

  const signup = useCallback(async (email: string, password: string, name?: string) => {
    try {
      const res = await apiFetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, name: name || "" }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        return { ok: false, error: data?.detail || "Could not create account." };
      }
      if (data?.token && typeof window !== "undefined") {
        window.localStorage.setItem(TOKEN_KEY, data.token);
      }
      setUser(data.user);
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message || "Failed to create account." };
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      /* ignore */
    }
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(TOKEN_KEY);
    }
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, isLoading, login, signup, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}
