"use client";

import { useState } from "react";
import { Lock, Sparkles, X } from "lucide-react";
import { PLANS, PlanTier, getUpgradeTierForFeature } from "@/lib/billing/plans";
import { cn } from "@/lib/utils";

interface UpgradeModalProps {
  isOpen: boolean;
  feature?: string;
  watermarkMode?: boolean;
  onClose: () => void;
  onExportWithWatermark?: () => void;
  onUpgrade?: (tier: PlanTier) => void;
}

export function UpgradeModal({
  isOpen,
  feature = "no_watermark",
  watermarkMode = false,
  onClose,
  onExportWithWatermark,
  onUpgrade,
}: UpgradeModalProps) {
  const [previewChoice, setPreviewChoice] = useState<"watermarked" | "clean">("clean");

  if (!isOpen) return null;

  const targetTier = watermarkMode ? "starter" : getUpgradeTierForFeature(feature);
  const plan = PLANS[targetTier];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-[480px] rounded-2xl border border-line bg-panel shadow-2xl p-6 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-primary/15 border border-primary/30 text-primary flex items-center justify-center">
              {watermarkMode ? <Sparkles className="w-4 h-4" /> : <Lock className="w-4 h-4" />}
            </div>
            <div>
              <h3 className="text-[16px] font-semibold text-text">
                {watermarkMode ? "Clean export used" : `Unlock ${plan.name} Export`}
              </h3>
              <p className="text-12 text-text-secondary">
                All your timeline edits stay safely preserved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upgrade modal"
            className="w-7 h-7 rounded-full flex items-center justify-center text-text-3 hover:text-text hover:bg-hover-fill cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {watermarkMode ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPreviewChoice("watermarked")}
                className={cn(
                  "rounded-xl border p-3 text-left transition-all cursor-pointer",
                  previewChoice === "watermarked"
                    ? "border-primary bg-primary/10"
                    : "border-line bg-card/60"
                )}
              >
                <div className="text-12 font-semibold text-text">Watermarked ($0)</div>
                <div className="text-11 text-text-tertiary mt-1">
                  Subtle “Made with Catch” mark in corner
                </div>
              </button>
              <button
                type="button"
                onClick={() => setPreviewChoice("clean")}
                className={cn(
                  "rounded-xl border p-3 text-left transition-all cursor-pointer",
                  previewChoice === "clean"
                    ? "border-primary bg-primary/10"
                    : "border-line bg-card/60"
                )}
              >
                <div className="text-12 font-semibold text-text">Clean 1080p ($9/mo)</div>
                <div className="text-11 text-text-tertiary mt-1">
                  Starter removes watermark + 300 credits/mo
                </div>
              </button>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={() => onUpgrade?.("starter")}
                className="w-full h-10 rounded-full bg-primary hover:bg-primary-hover text-white text-13 font-semibold cursor-pointer transition-colors"
              >
                Remove Watermark — Starter $9/mo
              </button>
              <button
                type="button"
                onClick={onExportWithWatermark}
                className="w-full h-9 rounded-full border border-line bg-card hover:bg-card-hover text-text-secondary text-12 font-medium cursor-pointer transition-colors"
              >
                Export with Watermark
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl border border-line bg-card/70 p-4 text-12 text-text-secondary">
              Exporting <span className="text-text font-medium">{feature.replace(/_/g, " ")}</span>{" "}
              requires <span className="text-primary font-semibold">{plan.name}</span> (${plan.monthlyUsd}/mo or ${plan.annualMonthlyUsd}/mo billed annually).
            </div>
            <button
              type="button"
              onClick={() => onUpgrade?.(targetTier)}
              className="w-full h-10 rounded-full bg-primary hover:bg-primary-hover text-white text-13 font-semibold cursor-pointer transition-colors"
            >
              Upgrade to {plan.name}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
