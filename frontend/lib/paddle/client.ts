import { initializePaddle, type Environments, type Paddle } from "@paddle/paddle-js";

let paddlePromise: Promise<Paddle> | null = null;

export interface PaddleConfig {
  environment: Environments;
  token: string;
}

/**
 * Reads Paddle client configuration strictly from env vars.
 * Fails loudly if either variable is missing or invalid so the app never
 * silently defaults to the wrong Paddle environment or account.
 */
export function getPaddleConfig(envOverride?: Environments): PaddleConfig {
  const rawEnv = (process.env.NEXT_PUBLIC_PADDLE_ENV?.trim() || envOverride || "").trim();
  const token = process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN?.trim();

  if (!rawEnv) {
    throw new Error(
      "Missing NEXT_PUBLIC_PADDLE_ENV. Set it to 'sandbox' or 'production' in your environment."
    );
  }
  if (rawEnv !== "sandbox" && rawEnv !== "production") {
    throw new Error(
      `Invalid NEXT_PUBLIC_PADDLE_ENV ('${rawEnv}'). Expected 'sandbox' or 'production'.`
    );
  }
  if (!token) {
    throw new Error(
      "Missing NEXT_PUBLIC_PADDLE_CLIENT_TOKEN in this Vercel build. Make sure it is added under Production and redeploy."
    );
  }
  if (rawEnv === "sandbox" && !token.startsWith("test_")) {
    throw new Error(
      "Paddle environment is 'sandbox' but NEXT_PUBLIC_PADDLE_CLIENT_TOKEN does not start with 'test_'."
    );
  }

  return { environment: rawEnv, token };
}

/**
 * Validates an optional country code from server request headers.
 * Keeps sentinel values like 'OTHERS' strictly app-side — returns undefined
 * when absent/invalid so Paddle.PricePreview() auto-detects from visitor IP.
 */
export function sanitizeCountryCode(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const code = raw.trim().toUpperCase();
  if (code === "OTHERS" || code === "XX" || code === "T1") return undefined;
  if (!/^[A-Z]{2}$/.test(code)) return undefined;
  return code;
}

export async function getPaddleInstance(envOverride?: Environments): Promise<Paddle> {
  if (typeof window === "undefined") {
    throw new Error("Paddle.js can only be initialized in the browser.");
  }

  if (!paddlePromise) {
    const { environment, token } = getPaddleConfig(envOverride);
    paddlePromise = initializePaddle({
      environment,
      token,
      checkout: {
        settings: {
          displayMode: "overlay",
          variant: "one-page",
        },
      },
    }).then((instance) => {
      if (!instance) {
        paddlePromise = null;
        throw new Error("Failed to initialize Paddle.js.");
      }
      return instance;
    });
  }

  return paddlePromise;
}
