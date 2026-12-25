"use client";

import React, { useState, useEffect } from "react";
import { X, Trash2, HardDrive, Check, Loader2, ShieldCheck, Users } from "lucide-react";
import { toast } from "sonner";
import { apiFetch, safeJson } from "@/lib/api";
import { cn } from "@/lib/utils";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const [cacheCapGb, setCacheCapGb] = useState(10);
  const [autoCleanup, setAutoCleanup] = useState(true);
  const [currentCacheBytes, setCurrentCacheBytes] = useState(0);
  const [defaultExportDir, setDefaultExportDir] = useState("");
  const [nicheInput, setNicheInput] = useState("");
  const [telemetryOptIn, setTelemetryOptIn] = useState(false);
  const [isDeletingTelemetry, setIsDeletingTelemetry] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  useEffect(() => {
    if (!isOpen) return;

    apiFetch("/api/settings")
      .then(async (res) => {
        if (!res.ok) return;
        const data = await safeJson(res);
        setCacheCapGb(data.cache_cap_gb || 10);
        setAutoCleanup(data.auto_cleanup ?? true);
        setCurrentCacheBytes(data.current_cache_bytes || 0);
        setDefaultExportDir(data.default_export_dir || "");
        setNicheInput(data.audience_niche || "");
      })
      .catch(() => {});

    apiFetch("/api/privacy/telemetry")
      .then(async (res) => {
        if (!res.ok) return;
        const data = await safeJson(res);
        setTelemetryOptIn(Boolean(data.telemetry_opt_in));
      })
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSaveSettings = async () => {
    setIsSaving(true);
    try {
      const res = await apiFetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cache_cap_gb: cacheCapGb,
          auto_cleanup: autoCleanup,
          default_export_dir: defaultExportDir,
          audience_niche: nicheInput.trim(),
        }),
      });
      if (!res.ok) throw new Error("Failed to save settings");
      toast.success("Settings saved");
      onClose();
    } catch (err: any) {
      toast.error(err?.message || "Could not save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearCache = async () => {
    setIsClearing(true);
    try {
      const res = await apiFetch("/api/cache/clear", { method: "POST" });
      if (!res.ok) throw new Error("Failed to clear cache");
      setCurrentCacheBytes(0);
      toast.success("Media cache cleared");
    } catch (err: any) {
      toast.error(err?.message || "Failed to clear cache");
    } finally {
      setIsClearing(false);
    }
  };

  const cacheSizeMb = Math.round(currentCacheBytes / (1024 * 1024));
  const sliderPct = ((cacheCapGb - 2) / (50 - 2)) * 100;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-xl p-4 sm:p-6 animate-in fade-in duration-150 select-none"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[460px] max-h-[84vh] flex flex-col rounded-[22px] bg-[#161820]/95 backdrop-blur-2xl border border-white/[0.11] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_32px_80px_rgba(0,0,0,0.65)] overflow-hidden text-left"
      >
        {/* Header */}
        <div className="px-6 pt-5 pb-4 flex items-center justify-between border-b border-white/[0.06] shrink-0">
          <div>
            <h2 className="text-[17px] font-semibold text-white tracking-[-0.02em] leading-tight">
              Settings
            </h2>
            <p className="text-[12px] text-white/50 mt-0.5">
              Catch Studio preferences
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="w-7 h-7 rounded-full bg-white/[0.07] hover:bg-white/[0.13] flex items-center justify-center text-white/60 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" strokeWidth={2.2} />
          </button>
        </div>

        {/* Grouped Inset Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Group 1: Storage */}
          <section className="space-y-1.5">
            <h3 className="px-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/40">
              Storage
            </h3>
            <div className="rounded-2xl bg-white/[0.04] border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
              {/* Cache Cap Slider Row */}
              <div className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="w-7 h-7 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                      <HardDrive className="w-3.5 h-3.5" />
                    </span>
                    <div>
                      <div className="text-[13px] font-medium text-white">Media Cache</div>
                      <div className="text-[11px] text-white/45">{cacheSizeMb} MB used</div>
                    </div>
                  </div>
                  <span className="text-[13px] font-semibold text-white tabular-nums">
                    {cacheCapGb} GB
                  </span>
                </div>

                {/* Custom Apple-style track slider */}
                <div className="relative flex items-center h-5">
                  <div className="absolute inset-x-0 h-[5px] rounded-full bg-white/[0.10] overflow-hidden">
                    <div
                      className="h-full bg-primary rounded-full transition-all duration-75"
                      style={{ width: `${sliderPct}%` }}
                    />
                  </div>
                  <input
                    type="range"
                    min="2"
                    max="50"
                    step="1"
                    value={cacheCapGb}
                    onChange={(e) => setCacheCapGb(Number(e.target.value))}
                    aria-label="Media cache limit in gigabytes"
                    className="relative w-full h-5 appearance-none bg-transparent cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-[18px] [&::-webkit-slider-thumb]:h-[18px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:shadow-[0_2px_6px_rgba(0,0,0,0.45)] [&::-webkit-slider-thumb]:transition-transform hover:[&::-webkit-slider-thumb]:scale-110"
                  />
                </div>
              </div>

              {/* Clear Cache Action Row */}
              <div className="px-4 py-3 flex items-center justify-between">
                <span className="text-[12px] text-white/55">
                  Older downloads clean up automatically
                </span>
                <button
                  type="button"
                  onClick={handleClearCache}
                  disabled={isClearing}
                  className="h-7 px-3 rounded-full bg-white/[0.06] hover:bg-rose-500/15 hover:text-rose-300 border border-white/[0.08] text-white/75 text-[11.5px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 shrink-0"
                >
                  {isClearing ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Trash2 className="w-3 h-3" />
                  )}
                  <span>Clear</span>
                </button>
              </div>
            </div>
          </section>

          {/* Group 2: Audience */}
          <section className="space-y-1.5">
            <h3 className="px-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/40">
              Clip Targeting
            </h3>
            <div className="rounded-2xl bg-white/[0.04] border border-white/[0.07] p-4 space-y-2.5">
              <div className="flex items-center gap-2.5">
                <span className="w-7 h-7 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                  <Users className="w-3.5 h-3.5" />
                </span>
                <div>
                  <div className="text-[13px] font-medium text-white">Target Audience</div>
                  <div className="text-[11px] text-white/45">
                    Guides AI clip selection for your niche
                  </div>
                </div>
              </div>
              <input
                type="text"
                value={nicheInput}
                onChange={(e) => setNicheInput(e.target.value)}
                placeholder="e.g. SaaS founders, fitness beginners, editors"
                className="w-full h-9 px-3 rounded-xl bg-black/30 border border-white/[0.09] text-[12.5px] text-white placeholder:text-white/30 focus:outline-none focus:border-primary/60 focus:ring-2 focus:ring-primary/20 transition-all"
              />
            </div>
          </section>

          {/* Group 3: Privacy */}
          <section className="space-y-1.5">
            <h3 className="px-1.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-white/40">
              Privacy
            </h3>
            <div className="rounded-2xl bg-white/[0.04] border border-white/[0.07] divide-y divide-white/[0.06] overflow-hidden">
              <div className="p-4 flex items-center justify-between gap-4">
                <div className="flex items-start gap-2.5 min-w-0">
                  <span className="w-7 h-7 rounded-lg bg-emerald-500/12 text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                    <ShieldCheck className="w-3.5 h-3.5" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-white">Improve Catch AI</div>
                    <div className="text-[11px] text-white/45 leading-snug mt-0.5">
                      Share anonymous clip preferences. Media stays on your device.
                    </div>
                  </div>
                </div>

                {/* Apple Pill Switch */}
                <button
                  type="button"
                  role="switch"
                  aria-checked={telemetryOptIn}
                  aria-label="Improve Catch AI"
                  onClick={async () => {
                    const next = !telemetryOptIn;
                    setTelemetryOptIn(next);
                    try {
                      await apiFetch("/api/privacy/telemetry", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ telemetry_opt_in: next }),
                      });
                      toast.success(next ? "Anonymous sharing enabled" : "Anonymous sharing disabled");
                    } catch {
                      setTelemetryOptIn(!next);
                      toast.error("Could not update privacy preference");
                    }
                  }}
                  className={cn(
                    "relative w-10 h-6 rounded-full p-0.5 transition-colors duration-200 shrink-0 cursor-pointer",
                    telemetryOptIn ? "bg-primary" : "bg-white/[0.15]"
                  )}
                >
                  <span
                    className={cn(
                      "block w-5 h-5 rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.4)] transition-transform duration-200",
                      telemetryOptIn ? "translate-x-4" : "translate-x-0"
                    )}
                  />
                </button>
              </div>

              <div className="px-4 py-2.5 flex items-center justify-end">
                <button
                  type="button"
                  disabled={isDeletingTelemetry}
                  onClick={async () => {
                    setIsDeletingTelemetry(true);
                    try {
                      const res = await apiFetch("/api/privacy/telemetry", { method: "DELETE" });
                      if (res.ok) toast.success("Shared data deleted");
                      else toast.error("Could not delete shared data");
                    } catch {
                      toast.error("Failed to reach server");
                    } finally {
                      setIsDeletingTelemetry(false);
                    }
                  }}
                  className="text-[11.5px] font-medium text-rose-400/90 hover:text-rose-300 transition-colors cursor-pointer disabled:opacity-45"
                >
                  {isDeletingTelemetry ? "Deleting…" : "Delete shared data"}
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* Sticky Frosted Footer */}
        <div className="px-5 py-3.5 border-t border-white/[0.06] bg-white/[0.02] flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-4 rounded-full bg-white/[0.06] hover:bg-white/[0.11] text-white/80 text-[12.5px] font-medium transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSaveSettings}
            disabled={isSaving}
            className="h-8 px-4 rounded-full bg-primary hover:bg-primary-hover text-white text-[12.5px] font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shadow-[0_4px_14px_rgba(124,92,255,0.35)]"
          >
            {isSaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
            )}
            <span>Save</span>
          </button>
        </div>
      </div>
    </div>
  );
}
