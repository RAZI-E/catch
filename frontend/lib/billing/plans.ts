/**
 * Single Source of Truth for Catch Pricing Plans, Feature Flags & Exact Copy.
 * Mirrored 1:1 from cloud_proxy/plans.py.
 */

export type PlanTier = "free" | "starter" | "pro" | "studio";
export type BillingInterval = "monthly" | "annual";

export const CORE_VALUE_RULE = "0 credits for edits & re-exports";
export const UNIT_PRICE_STUDIO_MONTHLY = "$1.63 / 100 min";
export const PRO_ANCHOR_COPY = "$10/mo less vs. OpusClip Pro monthly";
export const REFUND_GUARANTEE_COPY = "14-day money-back guarantee";

export interface PlanDefinition {
  id: PlanTier;
  name: string;
  featured?: boolean;
  monthlyUsd: number;
  annualMonthlyUsd: number;
  annualTotalUsd: number;
  credits: number;
  creditsLabel: string;
  creditsIsOneTime: boolean;
  maxResolution: "1080p" | "2K" | "4K";
  cleanExportsSummary: string;
  deviceLimit: number;
  unitPriceLabel?: string;
  anchorCopy?: string;
  features: string[];
  highlights: string[];
}

export const PLANS: Record<PlanTier, PlanDefinition> = {
  free: {
    id: "free",
    name: "Starter",
    monthlyUsd: 0,
    annualMonthlyUsd: 0,
    annualTotalUsd: 0,
    credits: 90,
    creditsLabel: "90 credits one-time on signup",
    creditsIsOneTime: true,
    maxResolution: "1080p",
    cleanExportsSummary: "1 clean export on signup, then watermarked",
    deviceLimit: 1,
    features: ["sandbox", "basic_templates", "timeline_cuts", "pro_live_preview"],
    highlights: [
      "90 credits one-time on signup",
      "1 clean 1080p export, then watermarked",
      "Full Catch Studio clip finding & batch upload",
      "Live preview & transcript search",
    ],
  },
  starter: {
    id: "starter",
    name: "Starter",
    monthlyUsd: 9,
    annualMonthlyUsd: 6.5,
    annualTotalUsd: 78,
    credits: 300,
    creditsLabel: "300 credits / mo",
    creditsIsOneTime: false,
    maxResolution: "1080p",
    cleanExportsSummary: "Unlimited clean 1080p exports",
    deviceLimit: 1,
    features: [
      "sandbox",
      "basic_templates",
      "timeline_cuts",
      "pro_live_preview",
      "no_watermark",
      "studio_full",
      "pacing_cuts",
      "hook_swap",
      "music_master",
      "sidecars",
    ],
    highlights: [
      "300 credits / mo (5 hrs source)",
      "No watermark · Unlimited 1080p",
      "Full Studio, pacing cuts & hook swap",
      "MusicMaster AI & SRT/VTT sidecars",
    ],
  },
  pro: {
    id: "pro",
    name: "Pro",
    featured: true,
    monthlyUsd: 19,
    annualMonthlyUsd: 13,
    annualTotalUsd: 156,
    credits: 900,
    creditsLabel: "900 credits / mo",
    creditsIsOneTime: false,
    maxResolution: "2K",
    cleanExportsSummary: "Unlimited clean 2K exports",
    deviceLimit: 1,
    anchorCopy: PRO_ANCHOR_COPY,
    features: [
      "sandbox",
      "basic_templates",
      "timeline_cuts",
      "pro_live_preview",
      "no_watermark",
      "studio_full",
      "pacing_cuts",
      "hook_swap",
      "music_master",
      "sidecars",
      "res_2k",
      "alpha_captions",
      "separate_layers",
      "poster_text",
      "adjustment_layers",
      "custom_templates",
      "batch_export",
      "rollover_2mo",
    ],
    highlights: [
      "900 credits / mo (15 hrs source)",
      "2K export · 2-month rollover (up to 1,800)",
      "Unlimited clean exports (no watermark)",
      "Parallel batch upload & export",
    ],
  },
  studio: {
    id: "studio",
    name: "Studio",
    monthlyUsd: 39,
    annualMonthlyUsd: 27,
    annualTotalUsd: 324,
    credits: 2400,
    creditsLabel: "2,400 credits / mo",
    creditsIsOneTime: false,
    maxResolution: "4K",
    cleanExportsSummary: "Unlimited clean 4K exports",
    deviceLimit: 3,
    unitPriceLabel: UNIT_PRICE_STUDIO_MONTHLY,
    features: [
      "sandbox",
      "basic_templates",
      "timeline_cuts",
      "pro_live_preview",
      "no_watermark",
      "studio_full",
      "pacing_cuts",
      "hook_swap",
      "music_master",
      "sidecars",
      "res_2k",
      "alpha_captions",
      "separate_layers",
      "poster_text",
      "adjustment_layers",
      "custom_templates",
      "batch_export",
      "rollover_2mo",
      "res_4k",
      "batch_folder_import",
      "priority_queue",
      "devices_3",
    ],
    highlights: [
      "2,400 credits / mo (40 hrs source)",
      "4K export · 3 active devices",
      "Priority parallel processing queue",
      UNIT_PRICE_STUDIO_MONTHLY,
    ],
  },
};

export const ORDERED_PLANS: PlanDefinition[] = [
  PLANS.free,
  PLANS.pro,
  PLANS.studio,
];

export function formatCreditsRequired(durationSeconds: number): number {
  if (!durationSeconds || durationSeconds <= 0) return 0;
  return Math.ceil(durationSeconds / 60);
}

export function getUpgradeTierForFeature(feature: string): PlanTier {
  if (["res_4k", "batch_folder_import", "priority_queue", "devices_3"].includes(feature)) {
    return "studio";
  }
  if (
    [
      "res_2k",
      "alpha_captions",
      "separate_layers",
      "poster_text",
      "adjustment_layers",
      "custom_templates",
      "batch_export",
    ].includes(feature)
  ) {
    return "pro";
  }
  return "pro";
}

export const DEFAULT_TELEMETRY_OPT_IN = false;
