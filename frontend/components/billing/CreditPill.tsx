"use client";

import { Sparkles } from "lucide-react";
import { PlanTier } from "@/lib/billing/plans";
import { cn } from "@/lib/utils";

interface CreditPillProps {
  tier?: PlanTier;
  creditsRemaining?: number;
  onClick?: () => void;
}

export function CreditPill({ tier = "free", creditsRemaining = 90, onClick }: CreditPillProps) {
  const isLow = creditsRemaining <= 15;
  const desktopLabel =
    tier === "free"
      ? `${creditsRemaining} min left`
      : `${tier.charAt(0).toUpperCase() + tier.slice(1)} · ${creditsRemaining} min`;
  const mobileLabel = `${creditsRemaining}m`;

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "h-7 px-2 sm:px-2.5 rounded-full border text-11 font-medium inline-flex items-center gap-1 sm:gap-1.5 transition-colors cursor-pointer shrink-0",
        isLow
          ? "border-amber-500/40 bg-amber-500/12 text-amber-300"
          : "border-primary/30 bg-primary/10 text-primary hover:bg-primary/15"
      )}
      title="View credits & plans"
    >
      <Sparkles className="w-3 h-3 shrink-0" />
      <span className="hidden sm:inline">{desktopLabel}</span>
      <span className="sm:hidden tabular-nums">{mobileLabel}</span>
    </button>
  );
}
