"use client";

import { useState } from "react";
import { ArrowRight, CheckCircle2, AlertCircle, Loader2, KeyRound, ExternalLink, ShieldCheck } from "lucide-react";
import { UrlField } from "@/components/shell/UrlField";
import { apiFetch, safeJson } from "@/lib/api";
import { toast } from "sonner";

interface FirstRunModalProps {
  isOpen: boolean;
  onComplete: () => void;
}

export function FirstRunModal({ isOpen, onComplete }: FirstRunModalProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [groqKey, setGroqKey] = useState("");
  const [isValidating, setIsValidating] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleValidateAndSaveKey = async () => {
    const trimmed = groqKey.trim();
    if (!trimmed) {
      setValidationError("Please enter your Groq API key.");
      return;
    }

    setIsValidating(true);
    setValidationError(null);

    try {
      const res = await apiFetch("/api/system/validate-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: trimmed }),
      });

      const data = await safeJson(res);
      if (data.valid) {
        // Save key securely via Electron safeStorage if in desktop app
        if ((window as any).catchDesktop?.saveGroqKey) {
          await (window as any).catchDesktop.saveGroqKey(trimmed);
        } else {
          localStorage.setItem("catch_groq_key", trimmed);
        }
        toast.success("Groq API key verified!");
        setStep(3);
      } else {
        if (data.error_type === "INVALID_KEY") {
          setValidationError("Invalid API key. Check your key at console.groq.com and try again.");
        } else if (data.error_type === "RATE_LIMITED") {
          setValidationError("Groq rate limit reached. Please wait a moment and retry.");
        } else if (data.error_type === "NO_INTERNET") {
          setValidationError("Could not connect to Groq. Please check your internet connection.");
        } else {
          setValidationError(data.message || "Failed to verify key.");
        }
      }
    } catch {
      setValidationError("Network error while validating key. Check connection.");
    } finally {
      setIsValidating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-in fade-in duration-150 select-none">
      <div className="relative w-full max-w-lg bg-panel border border-line rounded-2xl shadow-2xl p-6 sm:p-8 overflow-hidden text-left">
        {/* Progress Dots */}
        <div className="flex items-center gap-1.5 mb-6">
          <div className={`h-1.5 rounded-full transition-all duration-200 ${step === 1 ? "w-6 bg-primary" : "w-2 bg-hairline"}`} />
          <div className={`h-1.5 rounded-full transition-all duration-200 ${step === 2 ? "w-6 bg-primary" : "w-2 bg-hairline"}`} />
          <div className={`h-1.5 rounded-full transition-all duration-200 ${step === 3 ? "w-6 bg-primary" : "w-2 bg-hairline"}`} />
        </div>

        {/* Screen 1: Welcome */}
        {step === 1 && (
          <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-150">
            <div className="w-12 h-12 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center">
              <img src="/clip.png" alt="catch logo" className="w-7 h-7 object-contain" />
            </div>

            <div className="space-y-2">
              <h2 className="text-22 font-semibold text-text tracking-tight">
                Welcome to Catch
              </h2>
              <p className="text-13 text-text-secondary leading-relaxed">
                Turn long YouTube videos and podcasts into high-impact short-form viral clips, 100% locally on your machine.
              </p>
            </div>

            <button
              onClick={() => setStep(2)}
              className="w-full py-2.5 px-4 rounded-xl bg-primary hover:bg-primary/90 text-white font-medium text-13 flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
            >
              <span>Get started</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Screen 2: Add Groq Key */}
        {step === 2 && (
          <div className="space-y-5 animate-in fade-in slide-in-from-right-4 duration-150">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
                <KeyRound className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-16 font-semibold text-text tracking-tight">
                  Add your Groq API key
                </h3>
                <p className="text-12 text-text-muted">
                  Used for ultra-fast Whisper AI transcription and clip detection.
                </p>
              </div>
            </div>

            {/* 3 Short Steps */}
            <div className="bg-canvas/50 border border-hairline rounded-xl p-3.5 space-y-2 text-12 text-text-secondary">
              <div className="flex items-start gap-2">
                <span className="w-4 h-4 rounded-full bg-panel border border-line text-[10px] font-semibold flex items-center justify-center shrink-0 mt-0.5">1</span>
                <span>Get a free key at <a href="https://console.groq.com/keys" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline inline-flex items-center gap-0.5">console.groq.com <ExternalLink className="w-3 h-3" /></a></span>
              </div>
              <div className="flex items-start gap-2">
                <span className="w-4 h-4 rounded-full bg-panel border border-line text-[10px] font-semibold flex items-center justify-center shrink-0 mt-0.5">2</span>
                <span>Click <strong>Create API Key</strong> and copy your key</span>
              </div>
              <div className="flex items-start gap-2">
                <span className="w-4 h-4 rounded-full bg-panel border border-line text-[10px] font-semibold flex items-center justify-center shrink-0 mt-0.5">3</span>
                <span>Paste it below (stored securely in your OS keychain)</span>
              </div>
            </div>

            <div className="space-y-2">
              <input
                type="password"
                value={groqKey}
                onChange={(e) => {
                  setGroqKey(e.target.value);
                  setValidationError(null);
                }}
                placeholder="gsk_..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-panel border border-line focus:border-primary text-text text-13 outline-none font-mono transition-colors"
                autoFocus
              />

              {validationError && (
                <div className="flex items-center gap-2 text-12 text-red-400">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>{validationError}</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="px-4 py-2.5 rounded-xl bg-canvas hover:bg-hover text-text-secondary text-13 font-medium transition-colors cursor-pointer"
              >
                Back
              </button>
              <button
                type="button"
                onClick={handleValidateAndSaveKey}
                disabled={isValidating || !groqKey.trim()}
                className="flex-1 py-2.5 px-4 rounded-xl bg-primary hover:bg-primary/90 text-white font-medium text-13 flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 shadow-xs"
              >
                {isValidating ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Verifying key...</span>
                  </>
                ) : (
                  <>
                    <span>Verify & Continue</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Screen 3: Paste YouTube Link */}
        {step === 3 && (
          <div className="space-y-6 animate-in fade-in slide-in-from-right-4 duration-150">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-16 font-semibold text-text tracking-tight">
                  You're ready!
                </h3>
                <p className="text-12 text-text-muted">
                  Paste any YouTube link to discover clips.
                </p>
              </div>
            </div>

            <div className="w-full">
              <UrlField variant="hero" autoFocus={true} />
            </div>

            {/* One-time permission disclosure line */}
            <div className="p-3 bg-canvas/40 border border-hairline rounded-xl flex items-start gap-2.5 text-11 text-text-muted leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-text-tertiary shrink-0 mt-0.5" />
              <span>Use Catch with videos you own or have permission to use.</span>
            </div>

            <button
              type="button"
              onClick={onComplete}
              className="w-full py-2.5 px-4 rounded-xl bg-canvas hover:bg-hover text-text-secondary text-12 font-medium transition-colors cursor-pointer text-center"
            >
              Skip to Library
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
