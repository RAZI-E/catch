import { headers } from "next/headers";
import { PricingPageClient } from "@/components/pricing/PricingPageClient";

const isStaticExport =
  process.env.BUILD_TARGET === "desktop" || process.env.NEXT_EXPORT === "1";

export default async function PricingPage() {
  let detectedCountry: string | null = null;

  // Read visitor country from request headers on SSR/Vercel deployments.
  // When absent or statically exported, do not pass a country code so
  // Paddle.PricePreview() auto-detects location from the visitor's IP.
  if (!isStaticExport) {
    try {
      const h = await headers();
      const rawCountry =
        h.get("x-vercel-ip-country") || h.get("cf-ipcountry") || null;
      if (rawCountry && rawCountry.trim().toUpperCase() !== "OTHERS") {
        detectedCountry = rawCountry.trim().toUpperCase();
      }
    } catch {
      detectedCountry = null;
    }
  }

  return <PricingPageClient countryCode={detectedCountry} />;
}
