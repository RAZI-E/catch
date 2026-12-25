import type { Metadata } from "next";

const resolveSiteUrl = (): string => {
  if (process.env.NEXT_PUBLIC_SITE_URL) {
    const url = process.env.NEXT_PUBLIC_SITE_URL.trim();
    return url.startsWith("http") ? url : `https://${url}`;
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL.trim()}`;
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL.trim()}`;
  }
  return "https://trycatch.vercel.app";
};

export const SITE_URL = resolveSiteUrl().replace(/\/$/, "");
export const BRAND_NAME = "Catch Studio";
export const BRAND_DESCRIPTOR = "AI viral clip finder";
export const FULL_BRAND = "Catch Studio - AI viral clip finder";
export const DEFAULT_DESCRIPTION =
  "Catch Studio is an AI viral clip finder that processes single or multiple videos at once to find the best short-form moments with transcripts and clean 16:9 exports.";

export interface ConstructMetadataOptions {
  title?: string;
  description?: string;
  path?: string;
  noIndex?: boolean;
  ogType?: "website" | "article";
  publishedTime?: string;
  modifiedTime?: string;
  authors?: string[];
}

export function constructMetadata({
  title,
  description = DEFAULT_DESCRIPTION,
  path = "",
  noIndex = false,
  ogType = "website",
  publishedTime,
  modifiedTime,
  authors,
}: ConstructMetadataOptions = {}): Metadata {
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  const canonicalUrl = `${SITE_URL}${cleanPath === "/" ? "" : cleanPath}`;
  const pageTitle = title
    ? `${title} | ${FULL_BRAND}`
    : `${FULL_BRAND} | Find the Best Moments in YouTube Videos`;

  const ogImageUrl = `${SITE_URL}/api/og?title=${encodeURIComponent(
    title || FULL_BRAND
  )}&desc=${encodeURIComponent(description.slice(0, 110))}`;

  return {
    title: pageTitle,
    description,
    alternates: {
      canonical: canonicalUrl,
    },
    metadataBase: new URL(SITE_URL),
    openGraph: {
      title: pageTitle,
      description,
      url: canonicalUrl,
      siteName: FULL_BRAND,
      locale: "en_US",
      type: ogType,
      images: [
        {
          url: ogImageUrl,
          width: 1200,
          height: 630,
          alt: `${FULL_BRAND} - ${title || "AI Clip Finder"}`,
        },
      ],
      ...(publishedTime && { publishedTime }),
      ...(modifiedTime && { modifiedTime }),
      ...(authors && { authors }),
    },
    twitter: {
      card: "summary_large_image",
      title: pageTitle,
      description,
      images: [ogImageUrl],
      creator: "@catchclips",
      site: "@catchclips",
    },
    verification: {
      google: "a848b50d3091f05b",
    },
    robots: noIndex
      ? {
          index: false,
          follow: false,
          googleBot: {
            index: false,
            follow: false,
          },
        }
      : {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            "max-video-preview": -1,
            "max-image-preview": "large",
            "max-snippet": -1,
          },
        },
  };
}

export function getOrganizationSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: FULL_BRAND,
    alternateName: "Catch Clips",
    url: SITE_URL,
    logo: `${SITE_URL}/clip.png`,
    description: DEFAULT_DESCRIPTION,
    founder: {
      "@type": "Person",
      name: "Max",
      jobTitle: "Founder & Lead Engineer",
    },
    sameAs: [
      "https://github.com/RAZI-E/catch",
      "https://x.com/catchclips",
      "https://www.linkedin.com/company/catchclips",
    ],
  };
}

export function getWebSiteSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: FULL_BRAND,
    url: SITE_URL,
    description: DEFAULT_DESCRIPTION,
    potentialAction: {
      "@type": "SearchAction",
      target: `${SITE_URL}/find-best-moments-in-youtube-video?q={search_term_string}`,
      "query-input": "required name=search_term_string",
    },
  };
}

import { PRICING_CONFIG } from "@/lib/pricing-config";

export function getSoftwareApplicationSchema() {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: FULL_BRAND,
    applicationCategory: "MultimediaApplication",
    operatingSystem: "Web",
    offers: {
      "@type": "Offer",
      price: String(PRICING_CONFIG.free.priceMonthly),
      priceCurrency: "USD",
      description: `${PRICING_CONFIG.free.name} tier with ${PRICING_CONFIG.free.analysisMinutesPerMonth} analysis minutes per month and SRT export`,
    },
    description: DEFAULT_DESCRIPTION,
    featureList: [
      "AI Virality Scoring for long YouTube videos and podcasts",
      "Full synchronized Whisper transcripts with word-level timestamps",
      "One-click SRT caption generation formatted for Premiere Pro and DaVinci Resolve",
      "9:16 vertical crop export with dynamic speaker centering",
      "Multi-moment detection with hook, pacing, and payoff breakdowns",
    ],
  };
}

export function getArticleSchema({
  title,
  description,
  url,
  datePublished,
  dateModified,
}: {
  title: string;
  description: string;
  url: string;
  datePublished: string;
  dateModified?: string;
}) {
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: title,
    description,
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": url,
    },
    author: {
      "@type": "Person",
      name: "Max",
      jobTitle: "Founder & Technical Lead",
      url: `${SITE_URL}/about`,
    },
    publisher: {
      "@type": "Organization",
      name: FULL_BRAND,
      logo: {
        "@type": "ImageObject",
        url: `${SITE_URL}/clip.png`,
      },
    },
    datePublished,
    dateModified: dateModified || datePublished,
  };
}
