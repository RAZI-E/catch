"use client";

import { useEffect, useState } from "react";
import { Check, Loader2, Sparkles, X } from "lucide-react";
import {
  BillingInterval,
  CORE_VALUE_RULE,
  ORDERED_PLANS,
  PRO_ANCHOR_COPY,
  PlanTier,
  REFUND_GUARANTEE_COPY,
  UNIT_PRICE_STUDIO_MONTHLY,
} from "@/lib/billing/plans";
import { cn } from "@/lib/utils";

interface PricingModalProps {
  isOpen: boolean;
  currentTier?: PlanTier;
  loadingTier?: PlanTier | null;
  onClose: () => void;
  onSelectPlan?: (tier: PlanTier, interval: BillingInterval) => void;
}

export function PricingModal({
  isOpen,
  currentTier = "free",
  loadingTier = null,
  onClose,
  onSelectPlan,
}: PricingModalProps) {
  const [interval, setInterval] = useState<BillingInterval>("annual");

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-xl p-4 sm:p-6 animate-in fade-in duration-150 select-none"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Pricing plans"
        onClick={(e) => e.stopPropagation()}
        className="relative w-full max-w-[880px] max-h-[90vh] flex flex-col rounded-[24px] bg-panel dark:bg-[#14161E]/95 backdrop-blur-2xl border border-line dark:border-white/[0.11] shadow-[0_32px_80px_rgba(0,0,0,0.28)] dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_32px_90px_rgba(0,0,0,0.68)] overflow-hidden"
      >
        {/* Close button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close pricing"
          className="absolute right-5 top-5 z-10 w-8 h-8 rounded-full bg-recessed hover:bg-hover dark:bg-white/[0.07] dark:hover:bg-white/[0.13] flex items-center justify-center text-text-secondary hover:text-text transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" strokeWidth={2} />
        </button>

        {/* Centered Apple-style Header + Segmented Toggle */}
        <div className="px-6 pt-7 pb-5 flex flex-col items-center text-center shrink-0">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-primary text-[11px] font-semibold mb-3">
            <Sparkles className="w-3 h-3" />
            <span>{CORE_VALUE_RULE}</span>
          </div>

          <h2 className="text-[26px] sm:text-[28px] font-semibold tracking-[-0.03em] text-text leading-tight">
            Choose your plan
          </h2>
          <p className="text-[13px] text-text-secondary mt-1.5 max-w-md">
            1 credit = 1 source minute (rounded up). Simple, predictable pricing.
          </p>

          {/* Segmented Control */}
          <div className="mt-5 inline-flex items-center p-1 rounded-full bg-recessed dark:bg-white/[0.06] border border-line dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => setInterval("monthly")}
              className={cn(
                "h-8 px-4 rounded-full text-[12.5px] font-medium transition-all duration-150 cursor-pointer",
                interval === "monthly"
                  ? "bg-card text-text shadow-xs dark:bg-white/[0.14] dark:text-white"
                  : "text-text-secondary hover:text-text"
              )}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setInterval("annual")}
              className={cn(
                "h-8 px-4 rounded-full text-[12.5px] font-semibold transition-all duration-150 cursor-pointer flex items-center gap-1.5",
                interval === "annual"
                  ? "bg-primary text-white shadow-[0_2px_10px_rgba(109,74,255,0.38)]"
                  : "text-text-secondary hover:text-text"
              )}
            >
              <span>Annual</span>
              <span
                className={cn(
                  "px-1.5 py-0.5 rounded-full text-[10px] font-semibold leading-none",
                  interval === "annual"
                    ? "bg-white/20 text-white"
                    : "bg-primary/12 text-primary"
                )}
              >
                −30%
              </span>
            </button>
          </div>
        </div>

        {/* 3-Column Plans Grid */}
        <div className="px-6 pb-5 overflow-y-auto grid grid-cols-1 md:grid-cols-3 gap-4 items-stretch">
          {ORDERED_PLANS.map((plan) => {
            const displayPrice = interval === "annual" ? plan.annualMonthlyUsd : plan.monthlyUsd;
            const isCurrent = plan.id === currentTier;
            const isFeatured = Boolean(plan.featured);

            return (
              <div
                key={plan.id}
                className={cn(
                  "relative rounded-[20px] border p-5 flex flex-col justify-between transition-all duration-150 text-left",
                  isFeatured
                    ? "border-primary/45 bg-gradient-to-b from-primary/[0.09] via-primary/[0.03] to-card dark:from-primary/[0.14] dark:via-primary/[0.05] dark:to-white/[0.02] shadow-[0_12px_36px_rgba(109,74,255,0.14)]"
                    : "border-line dark:border-white/[0.08] bg-card dark:bg-white/[0.03]"
                )}
              >
                <div>
                  {/* Plan name + badge */}
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className="text-[15px] font-semibold tracking-[-0.01em] text-text">
                      {plan.name}
                    </span>
                    {isFeatured && (
                      <span className="px-2.5 py-0.5 rounded-full bg-primary text-white text-[10.5px] font-semibold tracking-wide">
                        Popular
                      </span>
                    )}
                  </div>

                  {/* Price block */}
                  <div className="min-h-[62px]">
                    <div className="flex items-baseline gap-1">
                      <span className="text-[36px] font-semibold tracking-[-0.035em] text-text tabular-nums leading-none">
                        ${displayPrice % 1 === 0 ? displayPrice : displayPrice.toFixed(2)}
                      </span>
                      <span className="text-[13px] text-text-tertiary font-medium">/mo</span>
                    </div>

                    {interval === "annual" && plan.annualTotalUsd > 0 ? (
                      <p className="text-[11.5px] text-text-tertiary mt-1.5 tabular-nums">
                        ${plan.annualTotalUsd}/yr billed annually
                      </p>
                    ) : plan.id === "free" ? (
                      <p className="text-[11.5px] text-text-tertiary mt-1.5">
                        Free forever · 90 min included
                      </p>
                    ) : plan.id === "pro" ? (
                      <p className="text-[11.5px] text-primary font-medium mt-1.5">
                        {PRO_ANCHOR_COPY}
                      </p>
                    ) : (
                      <p className="text-[11.5px] text-emerald-500 dark:text-emerald-400 font-medium mt-1.5">
                        {UNIT_PRICE_STUDIO_MONTHLY}
                      </p>
                    )}
                  </div>

                  {/* Hairline divider */}
                  <div className="h-px bg-line dark:bg-white/[0.07] my-4" />

                  {/* Highlights */}
                  <ul className="space-y-2.5">
                    {plan.highlights.map((h) => (
                      <li key={h} className="flex items-start gap-2.5 text-[12.5px] text-text-secondary leading-snug">
                        <span
                          className={cn(
                            "w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5",
                            isFeatured
                              ? "bg-primary/20 text-primary"
                              : "bg-recessed dark:bg-white/[0.08] text-text-secondary"
                          )}
                        >
                          <Check className="w-2.5 h-2.5" strokeWidth={2.75} />
                        </span>
                        <span>{h}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Action button */}
                <button
                  type="button"
                  disabled={isCurrent || loadingTier !== null}
                  onClick={() => onSelectPlan?.(plan.id, interval)}
                  className={cn(
                    "mt-6 w-full h-10 rounded-full text-[13px] font-semibold transition-all duration-150 cursor-pointer inline-flex items-center justify-center gap-2 disabled:opacity-65",
                    isCurrent
                      ? "bg-recessed dark:bg-white/[0.06] text-text-tertiary cursor-default"
                      : isFeatured
                      ? "bg-primary hover:bg-primary-hover text-white shadow-[0_6px_20px_rgba(109,74,255,0.35)]"
                      : "bg-recessed hover:bg-hover dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-text"
                  )}
                >
                  {loadingTier === plan.id && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>
                    {isCurrent
                      ? "Current plan"
                      : loadingTier === plan.id
                      ? "Opening checkout…"
                      : plan.id === "free"
                      ? "Start Starter"
                      : `Choose ${plan.name}`}
                  </span>
                </button>
              </div>
            );
          })}
        </div>

        {/* Quiet Trust Footer */}
        <div className="px-6 py-3.5 border-t border-line dark:border-white/[0.06] bg-recessed/50 dark:bg-white/[0.02] text-center text-[11.5px] text-text-tertiary shrink-0">
          {REFUND_GUARANTEE_COPY} · Cancel anytime · No API keys required
        </div>
      </div>
    </div>
  );
}
