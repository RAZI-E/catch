export interface PlanConfig {
  name: string;
  priceMonthly: number;
  cadence: string;
  analysisMinutesPerMonth: number | "Unlimited";
  clipExportsPerMonth: number | "Unlimited";
  tagline: string;
  features: string[];
}

export const PRICING_CONFIG: {
  free: PlanConfig;
  pro?: PlanConfig;
  lastVerifiedDate: string;
} = {
  free: {
    name: "Desktop (Free)",
    priceMonthly: 0,
    cadence: "forever free",
    analysisMinutesPerMonth: "Unlimited",
    clipExportsPerMonth: "Unlimited",
    tagline: "Free desktop app. Bring your own Groq API key.",
    features: [
      "100% local processing on Windows and macOS",
      "Unlimited clip and audio exports",
      "Zero server watermarks or quotas",
      "Word-level Whisper AI transcription",
      "SRT caption export for Premiere Pro & DaVinci Resolve",
      "9:16 vertical crop with dynamic framing",
      "Zero subscription fees (bring your own Groq API key)",
    ],
  },
  lastVerifiedDate: "2026",
};
