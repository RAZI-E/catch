export type BillingCycle = "month" | "year";

export interface Tier {
  name: "Starter" | "Pro" | "Advanced";
  description: string;
  features: string[];
  priceId: { month: string; year: string };
  featured?: boolean;
}

/**
 * Editable 3-tier catalog for Catch Studio.
 * Price IDs are read from NEXT_PUBLIC_PADDLE_PRICE_* env vars (never hard-coded).
 */
export const TIERS: Tier[] = [
  {
    name: "Starter",
    description: "Everything you need to start turning long videos into viral clips.",
    features: [
      "AI viral moment detection",
      "Clean 1080p MP4 exports",
      "Smart transcript search",
      "Single-video & local uploads",
    ],
    priceId: {
      month: process.env.NEXT_PUBLIC_PADDLE_PRICE_STARTER_MONTH ?? "",
      year: process.env.NEXT_PUBLIC_PADDLE_PRICE_STARTER_YEAR ?? "",
    },
  },
  {
    name: "Pro",
    description: "For creators publishing shorts and clips every week.",
    featured: true,
    features: [
      "More monthly source minutes",
      "Crisp 2K QHD exports",
      "Unlimited clean exports (no watermark)",
      "Parallel batch upload & processing",
    ],
    priceId: {
      month: process.env.NEXT_PUBLIC_PADDLE_PRICE_PRO_MONTH ?? "",
      year: process.env.NEXT_PUBLIC_PADDLE_PRICE_PRO_YEAR ?? "",
    },
  },
  {
    name: "Advanced",
    description: "Built for teams, agencies, and high-volume clip pipelines.",
    features: [
      "Highest monthly source minutes",
      "Ultra-sharp 4K UHD exports",
      "Priority parallel processing queue",
      "Multi-device access (up to 3 devices)",
    ],
    priceId: {
      month: process.env.NEXT_PUBLIC_PADDLE_PRICE_ADVANCED_MONTH ?? "",
      year: process.env.NEXT_PUBLIC_PADDLE_PRICE_ADVANCED_YEAR ?? "",
    },
  },
];
