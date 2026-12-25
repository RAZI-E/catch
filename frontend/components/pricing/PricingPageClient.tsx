"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, Check, Loader2, Sparkles } from "lucide-react";
import { toast } from "sonner";
import type { Paddle } from "@paddle/paddle-js";
import { apiFetch, safeJson } from "@/lib/api";
import {
  ORDERED_PLANS,
  PRO_ANCHOR_COPY,
  REFUND_GUARANTEE_COPY,
  UNIT_PRICE_STUDIO_MONTHLY,
  type PlanTier,
} from "@/lib/billing/plans";
import { getPaddleInstance, sanitizeCountryCode } from "@/lib/paddle/client";
import { TIERS, type BillingCycle, type Tier } from "@/lib/paddle/tiers";
import { cn } from "@/lib/utils";

interface PricingPageClientProps {
  /** 2-letter ISO country code detected server-side (e.g. from x-vercel-ip-country). */
  countryCode?: string | null;
  /** Signed-in customer email, if available, used to prefill Paddle Checkout. */
  customerEmail?: string | null;
}

interface PricePreviewEntry {
  subtotal: string;
  total: string;
  tax: string;
}

export function PricingPageClient({
  countryCode,
  customerEmail,
}: PricingPageClientProps) {
  const router = useRouter();
  const [cycle, setCycle] = useState<BillingCycle>("year");
  const [paddle, setPaddle] = useState<Paddle | null>(null);
  const [prices, setPrices] = useState<Record<string, PricePreviewEntry>>({});
  const [isLoadingPrices, setIsLoadingPrices] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [resolvedCountry, setResolvedCountry] = useState<string | null>(null);
  const [useBackendCheckout, setUseBackendCheckout] = useState(false);
  const [loadingPlan, setLoadingPlan] = useState<PlanTier | null>(null);

  const hasClientPaddleToken = Boolean(
    process.env.NEXT_PUBLIC_PADDLE_ENV?.trim() &&
      process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN?.trim()
  );
  const hasClientPriceIds = TIERS.some((t) => Boolean(t.priceId.month || t.priceId.year));

  // Initialize Paddle.js whenever env + client token are present (needed for ?_ptxn= checkout overlays too!)
  useEffect(() => {
    const ptxn =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("_ptxn")
        : null;

    if (!hasClientPaddleToken) {
      setUseBackendCheckout(true);
      setIsLoadingPrices(false);
      if (ptxn) {
        setErrorMsg(
          "To complete Paddle Checkout here, add NEXT_PUBLIC_PADDLE_ENV and NEXT_PUBLIC_PADDLE_CLIENT_TOKEN in Vercel -> Settings -> Environment Variables and redeploy."
        );
      }
      return;
    }

    if (!hasClientPriceIds) {
      setUseBackendCheckout(true);
      setIsLoadingPrices(false);
    }

    let active = true;
    getPaddleInstance()
      .then((instance) => {
        if (active) setPaddle(instance);
      })
      .catch((err: unknown) => {
        if (active) {
          setUseBackendCheckout(true);
          setIsLoadingPrices(false);
          if (ptxn) {
            setErrorMsg(
              err instanceof Error ? err.message : "Could not initialize Paddle Checkout."
            );
          }
        }
      });
    return () => {
      active = false;
    };
  }, [hasClientPaddleToken, hasClientPriceIds]);

  const handleBackendCheckout = async (tier: PlanTier) => {
    if (tier === "free") {
      router.push("/");
      return;
    }
    if (loadingPlan !== null) return;
    setLoadingPlan(tier);
    setErrorMsg(null);
    try {
      const interval = cycle === "year" ? "annual" : "monthly";
      const res = await apiFetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tier,
          interval,
          ...(customerEmail ? { email: customerEmail } : {}),
        }),
      });
      const data = await safeJson(res);
      if (!res.ok) {
        throw new Error(data?.detail || `Checkout failed (HTTP ${res.status})`);
      }
      if (data?.checkout_url) {
        window.open(data.checkout_url, "_blank", "noopener,noreferrer");
        toast.success(`Opened Paddle Checkout for ${tier === "pro" ? "Pro" : "Studio"}`);
      } else {
        throw new Error("No checkout URL returned by Paddle.");
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not start Paddle Checkout.";
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setLoadingPlan(null);
    }
  };

  // Fetch country-localized totals via Paddle.PricePreview() (no frontend price math)
  useEffect(() => {
    if (!paddle || !hasClientPriceIds) return;

    const items = TIERS.map((tier) => ({
      priceId: tier.priceId[cycle],
      quantity: 1,
    })).filter((item) => Boolean(item.priceId));

    if (items.length === 0) {
      setErrorMsg(
        "Missing Paddle price IDs. Set NEXT_PUBLIC_PADDLE_PRICE_* variables in your environment."
      );
      setIsLoadingPrices(false);
      return;
    }

    let cancelled = false;
    setIsLoadingPrices(true);
    setErrorMsg(null);

    const safeCountry = sanitizeCountryCode(countryCode);
    const requestPayload = safeCountry
      ? { items, address: { countryCode: safeCountry } }
      : { items };

    paddle
      .PricePreview(requestPayload)
      .then((preview) => {
        if (cancelled) return;
        const nextPrices: Record<string, PricePreviewEntry> = {};
        for (const lineItem of preview.data.details.lineItems) {
          nextPrices[lineItem.price.id] = {
            subtotal: lineItem.formattedTotals.subtotal,
            total: lineItem.formattedTotals.total,
            tax: lineItem.formattedTotals.tax,
          };
        }
        setPrices(nextPrices);
        setResolvedCountry(preview.data.address?.countryCode ?? safeCountry ?? null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setErrorMsg(
          err instanceof Error
            ? `Could not load localized prices: ${err.message}`
            : "Could not load localized prices from Paddle."
        );
      })
      .finally(() => {
        if (!cancelled) setIsLoadingPrices(false);
      });

    return () => {
      cancelled = true;
    };
  }, [paddle, cycle, countryCode]);

  // If redirected here with ?_ptxn=<id> from Paddle, auto-open the overlay checkout.
  useEffect(() => {
    if (!paddle || typeof window === "undefined") return;
    const ptxn = new URLSearchParams(window.location.search).get("_ptxn");
    if (!ptxn) return;
    const successUrl = `${window.location.origin}/welcome`;
    paddle.Checkout.open({
      transactionId: ptxn,
      settings: {
        displayMode: "overlay",
        variant: "one-page",
        successUrl,
      },
    });
  }, [paddle]);

  const handleSubscribe = (tier: Tier) => {
    const priceId = tier.priceId[cycle];
    if (!paddle) {
      setErrorMsg("Paddle Checkout is not initialized yet.");
      return;
    }
    if (!priceId) {
      setErrorMsg(`Missing Paddle price ID for ${tier.name} (${cycle}).`);
      return;
    }

    const successUrl =
      typeof window !== "undefined" ? `${window.location.origin}/welcome` : "/welcome";

    const checkoutOptions: Parameters<Paddle["Checkout"]["open"]>[0] = {
      items: [{ priceId, quantity: 1 }],
      settings: {
        displayMode: "overlay",
        variant: "one-page",
        successUrl,
      },
      ...(customerEmail ? { customer: { email: customerEmail } } : {}),
    };

    paddle.Checkout.open(checkoutOptions);
  };

  return (
    <main className="flex-1 overflow-y-auto bg-canvas text-text px-5 py-12 sm:py-16">
      <div className="w-full max-w-[1040px] mx-auto flex flex-col items-center">
        {/* Header */}
        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary/10 border border-primary/20 text-primary text-[11.5px] font-semibold mb-4">
          <Sparkles className="w-3.5 h-3.5" />
          <span>Simple, localized pricing</span>
        </div>

        <h1 className="text-[32px] sm:text-[42px] font-semibold tracking-[-0.035em] text-center leading-tight">
          Choose your Catch Studio plan
        </h1>
        <p className="text-[14.5px] sm:text-[15.5px] text-text-secondary text-center mt-2.5 max-w-xl">
          Find viral clips from long videos and export cleanly. Prices and applicable taxes are localized automatically at checkout.
        </p>

        {/* Monthly / Yearly Segmented Toggle */}
        <div className="mt-7 inline-flex items-center p-1 rounded-full bg-recessed dark:bg-white/[0.06] border border-line dark:border-white/[0.08]">
          <button
            type="button"
            onClick={() => setCycle("month")}
            className={cn(
              "h-9 px-5 rounded-full text-[13px] font-medium transition-all cursor-pointer",
              cycle === "month"
                ? "bg-card text-text shadow-xs dark:bg-white/[0.14] dark:text-white"
                : "text-text-secondary hover:text-text"
            )}
          >
            Monthly
          </button>
          <button
            type="button"
            onClick={() => setCycle("year")}
            className={cn(
              "h-9 px-5 rounded-full text-[13px] font-semibold transition-all cursor-pointer",
              cycle === "year"
                ? "bg-primary text-white shadow-[0_4px_14px_rgba(109,74,255,0.35)]"
                : "text-text-secondary hover:text-text"
            )}
          >
            Yearly
          </button>
        </div>

        {resolvedCountry && (
          <p className="mt-3 text-[12px] text-text-tertiary">
            Showing localized prices for <span className="font-medium text-text-secondary">{resolvedCountry}</span>
          </p>
        )}

        {/* Loud Configuration / API Error Banner */}
        {errorMsg && (
          <div
            role="alert"
            className="mt-6 w-full max-w-2xl rounded-2xl border border-danger/40 bg-danger/10 px-4 py-3 flex items-start gap-2.5 text-[12.5px] text-danger"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* 3-Tier Cards */}
        <div className="mt-10 w-full grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
          {useBackendCheckout
            ? ORDERED_PLANS.map((plan) => {
                const displayPrice =
                  cycle === "year" ? plan.annualMonthlyUsd : plan.monthlyUsd;
                const isFeatured = Boolean(plan.featured);
                const isBusy = loadingPlan === plan.id;

                return (
                  <div
                    key={plan.id}
                    className={cn(
                      "rounded-[22px] border p-6 flex flex-col justify-between transition-all",
                      isFeatured
                        ? "border-primary/45 bg-gradient-to-b from-primary/[0.09] via-primary/[0.03] to-card dark:from-primary/[0.14] dark:via-primary/[0.05] dark:to-white/[0.02] shadow-[0_14px_40px_rgba(109,74,255,0.14)]"
                        : "border-line dark:border-white/[0.08] bg-card dark:bg-white/[0.03]"
                    )}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-text">
                          {plan.name}
                        </h2>
                        {isFeatured && (
                          <span className="px-2.5 py-0.5 rounded-full bg-primary text-white text-[10.5px] font-semibold">
                            Popular
                          </span>
                        )}
                      </div>

                      <div className="mt-5 min-h-[58px] flex flex-col justify-center">
                        <div className="flex items-baseline gap-1">
                          <span className="text-[36px] font-semibold tracking-[-0.035em] text-text tabular-nums leading-none">
                            ${displayPrice % 1 === 0 ? displayPrice : displayPrice.toFixed(2)}
                          </span>
                          <span className="text-[13px] text-text-tertiary font-medium">
                            /mo
                          </span>
                        </div>
                        {cycle === "year" && plan.annualTotalUsd > 0 ? (
                          <span className="text-[11.5px] text-text-tertiary mt-1.5 tabular-nums">
                            ${plan.annualTotalUsd}/yr billed annually
                          </span>
                        ) : plan.id === "free" ? (
                          <span className="text-[11.5px] text-text-tertiary mt-1.5">
                            Free forever · 90 min included
                          </span>
                        ) : plan.id === "pro" ? (
                          <span className="text-[11.5px] text-primary font-medium mt-1.5">
                            {PRO_ANCHOR_COPY}
                          </span>
                        ) : (
                          <span className="text-[11.5px] text-emerald-500 dark:text-emerald-400 font-medium mt-1.5">
                            {UNIT_PRICE_STUDIO_MONTHLY}
                          </span>
                        )}
                      </div>

                      <div className="h-px bg-line dark:bg-white/[0.07] my-5" />

                      <ul className="space-y-2.5">
                        {plan.highlights.map((feature) => (
                          <li
                            key={feature}
                            className="flex items-start gap-2.5 text-[13px] text-text-secondary leading-snug"
                          >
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
                            <span>{feature}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={loadingPlan !== null}
                      onClick={() => void handleBackendCheckout(plan.id)}
                      className={cn(
                        "mt-7 w-full h-11 rounded-full text-[13.5px] font-semibold transition-all cursor-pointer inline-flex items-center justify-center gap-2 disabled:opacity-55",
                        isFeatured
                          ? "bg-primary hover:bg-primary-hover text-white shadow-[0_6px_20px_rgba(109,74,255,0.35)]"
                          : "bg-recessed hover:bg-hover dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-text"
                      )}
                    >
                      {isBusy && <Loader2 className="w-4 h-4 animate-spin" />}
                      <span>
                        {isBusy
                          ? "Opening checkout…"
                          : plan.id === "free"
                          ? "Start Starter"
                          : `Subscribe to ${plan.name}`}
                      </span>
                    </button>
                  </div>
                );
              })
            : TIERS.map((tier) => {
            const priceId = tier.priceId[cycle];
            const preview = priceId ? prices[priceId] : undefined;
            const isFeatured = Boolean(tier.featured);

            return (
              <div
                key={tier.name}
                className={cn(
                  "rounded-[22px] border p-6 flex flex-col justify-between transition-all",
                  isFeatured
                    ? "border-primary/45 bg-gradient-to-b from-primary/[0.09] via-primary/[0.03] to-card dark:from-primary/[0.14] dark:via-primary/[0.05] dark:to-white/[0.02] shadow-[0_14px_40px_rgba(109,74,255,0.14)]"
                    : "border-line dark:border-white/[0.08] bg-card dark:bg-white/[0.03]"
                )}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-[17px] font-semibold tracking-[-0.015em] text-text">
                      {tier.name}
                    </h2>
                    {isFeatured && (
                      <span className="px-2.5 py-0.5 rounded-full bg-primary text-white text-[10.5px] font-semibold">
                        Popular
                      </span>
                    )}
                  </div>

                  <p className="text-[13px] text-text-secondary mt-2 min-h-[38px]">
                    {tier.description}
                  </p>

                  {/* Strictly Paddle formattedTotals — zero frontend price math or re-formatting */}
                  <div className="mt-5 min-h-[58px] flex flex-col justify-center">
                    {isLoadingPrices ? (
                      <div className="flex items-center gap-2 text-text-tertiary text-[13px]">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Loading localized price…</span>
                      </div>
                    ) : preview ? (
                      <>
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-[36px] font-semibold tracking-[-0.035em] text-text leading-none">
                            {preview.total}
                          </span>
                          <span className="text-[13px] text-text-tertiary font-medium">
                            / {cycle === "year" ? "year" : "month"}
                          </span>
                        </div>
                        <span className="text-[11.5px] text-text-tertiary mt-1.5">
                          Subtotal {preview.subtotal} · Tax {preview.tax}
                        </span>
                      </>
                    ) : (
                      <span className="text-[13px] text-text-tertiary">
                        Price unavailable
                      </span>
                    )}
                  </div>

                  <div className="h-px bg-line dark:bg-white/[0.07] my-5" />

                  <ul className="space-y-2.5">
                    {tier.features.map((feature) => (
                      <li
                        key={feature}
                        className="flex items-start gap-2.5 text-[13px] text-text-secondary leading-snug"
                      >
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
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={!paddle || !priceId || isLoadingPrices}
                  onClick={() => handleSubscribe(tier)}
                  className={cn(
                    "mt-7 w-full h-11 rounded-full text-[13.5px] font-semibold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed",
                    isFeatured
                      ? "bg-primary hover:bg-primary-hover text-white shadow-[0_6px_20px_rgba(109,74,255,0.35)]"
                      : "bg-recessed hover:bg-hover dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-text"
                  )}
                >
                  Subscribe
                </button>
              </div>
            );
          })}
        </div>
        <p className="mt-8 text-[12px] text-text-tertiary text-center">
          {REFUND_GUARANTEE_COPY} · Cancel anytime · No API keys required
        </p>
      </div>
    </main>
  );
}
