"use client";

const AI_REFERRER_DOMAINS = [
  "chatgpt.com",
  "perplexity.ai",
  "gemini.google.com",
  "claude.ai",
  "copilot.microsoft.com",
  "you.com",
];

export interface AiReferralInfo {
  isAiReferral: boolean;
  source: string | null;
  detectedAt: string;
}

export function detectAndTrackAiReferral(): AiReferralInfo {
  if (typeof window === "undefined") {
    return { isAiReferral: false, source: null, detectedAt: "" };
  }

  try {
    // Check if session already tagged
    const existing = sessionStorage.getItem("catch_ai_referral");
    if (existing) {
      return JSON.parse(existing);
    }

    const referrer = document.referrer.toLowerCase();
    const urlParams = new URLSearchParams(window.location.search);
    const utmSource = (urlParams.get("utm_source") || "").toLowerCase();

    let matchedSource: string | null = null;

    for (const domain of AI_REFERRER_DOMAINS) {
      if (referrer.includes(domain) || utmSource.includes(domain.split(".")[0])) {
        matchedSource = domain;
        break;
      }
    }

    if (matchedSource) {
      const info: AiReferralInfo = {
        isAiReferral: true,
        source: matchedSource,
        detectedAt: new Date().toISOString(),
      };

      sessionStorage.setItem("catch_ai_referral", JSON.stringify(info));

      // Emit GA4 event if gtag is initialized
      if (typeof (window as any).gtag === "function") {
        (window as any).gtag("event", "ai_referral_landing", {
          ai_source: matchedSource,
          landing_page: window.location.pathname,
        });
      }

      return info;
    }
  } catch {
    /* ignore */
  }

  return { isAiReferral: false, source: null, detectedAt: "" };
}
