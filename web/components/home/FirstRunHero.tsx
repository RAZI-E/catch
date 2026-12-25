"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowDown,
  ArrowRight,
  Captions,
  FolderOpen,
  Film,
  Layers,
  Scissors,
  Sparkles,
  Upload,
  Wand2,
  Zap,
} from "lucide-react";
import { UrlField } from "@/components/shell/UrlField";
import { CatchLogo } from "@/components/shell/CatchLogo";
import { HERO_WORDS } from "@/lib/hero-words";

const WAVEFORM_BARS = [
  18, 32, 48, 26, 62, 74, 44, 28, 56, 84, 92, 68, 36, 22, 42, 76, 88, 60, 30, 52,
  70, 96, 78, 46, 24, 38, 66, 82, 54, 34, 64, 90, 72, 40, 20, 48, 74, 58, 30, 24,
];

const HIGHLIGHTS = [
  { icon: Zap, label: "Frame-exact razor cuts" },
  { icon: Captions, label: "Word-by-word captions" },
  { icon: Layers, label: "Full-width multi-track NLE" },
  { icon: Sparkles, label: "AI hook & context scoring" },
];

const STEPS = [
  {
    num: "01",
    icon: Upload,
    title: "Paste a link or upload a video",
    description:
      "Paste a YouTube link, or if YouTube blocks the download, simply download the video and drop MP4, MOV, MKV, WebM, MP3, or WAV files here.",
  },
  {
    num: "02",
    icon: Wand2,
    title: "AI finds viral moments",
    description:
      "Automatically detects high-retention hooks with sentence-snapped ±5s context padding and editable In/Out bounds.",
  },
  {
    num: "03",
    icon: Scissors,
    title: "Cut & caption like a pro",
    description:
      "Refine on a full-width Premiere-style NLE timeline with high-res waveforms, linked razor cuts, and viral caption looks.",
  },
];

export function FirstRunHero() {
  const [wordIdx, setWordIdx] = useState(0);
  const [prevIdx, setPrevIdx] = useState<number | null>(null);

  useEffect(() => {
    const timer = setInterval(() => {
      setWordIdx((current) => {
        setPrevIdx(current);
        return (current + 1) % HERO_WORDS.length;
      });
    }, 2800);
    return () => clearInterval(timer);
  }, []);

  const scrollToHowItWorks = () => {
    document.getElementById("how-it-works")?.scrollIntoView({ behavior: "smooth" });
  };

  return (
    <div className="flex-1 w-full overflow-y-auto overflow-x-hidden bg-canvas relative">
      {/* Subtle Studio Ambient Backdrop + Radial Dot Grid */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[620px] overflow-hidden"
      >
        <div className="absolute inset-0 studio-hero-grid" />
        <div className="absolute left-1/2 -top-32 -translate-x-1/2 w-[960px] h-[460px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(124,92,255,0.20)_0%,rgba(79,70,229,0.08)_42%,transparent_72%)] blur-2xl" />
      </div>

      {/* Pure Full-Screen Hero Section: ONLY headline + search bar */}
      <section className="relative w-full max-w-[1120px] min-h-[calc(100vh-48px)] mx-auto px-5 sm:px-6 flex flex-col items-center justify-center text-center">
        {/* Always-Single-Line Headline (desktop/tablet) + Fixed-Line Mobile + Zero-CLS Smooth Word Transition */}
        <h1 className="w-full font-semibold text-text tracking-[-0.03em] leading-[1.2] text-[clamp(1.6rem,3.5vw,2.9rem)] flex flex-col sm:flex-row sm:flex-nowrap items-center justify-center sm:whitespace-nowrap gap-y-0.5 sm:gap-x-[0.26em]">
          <span className="shrink-0">Find the best moments in any</span>
          <span className="relative inline-grid overflow-hidden align-bottom h-[1.24em] items-center justify-items-center sm:justify-items-start shrink-0">
            {prevIdx !== null && (
              <span
                key={`exit-${prevIdx}-${wordIdx}`}
                aria-hidden="true"
                className="col-start-1 row-start-1 whitespace-nowrap bg-gradient-to-r from-[#9A82FF] via-[#7C5CFF] to-[#C2B1FF] bg-clip-text text-transparent hero-word-exit"
              >
                {HERO_WORDS[prevIdx]}
              </span>
            )}
            <span
              key={`enter-${wordIdx}`}
              className="col-start-1 row-start-1 whitespace-nowrap bg-gradient-to-r from-[#9A82FF] via-[#7C5CFF] to-[#C2B1FF] bg-clip-text text-transparent hero-word-enter"
            >
              {HERO_WORDS[wordIdx]}
            </span>
          </span>
        </h1>

        {/* Primary Input Bar (ONLY element under headline) */}
        <div className="w-full mt-8 max-w-[640px]">
          <UrlField variant="hero" autoFocus={true} showNiche={false} />
        </div>
      </section>

      {/* Everything Else Below the Hero Fold */}
      <section className="relative w-full max-w-[1120px] mx-auto px-5 sm:px-6 pt-12 pb-16 flex flex-col items-center text-center border-t border-white/[0.06]">
        {/* Status Pill */}
        <div className="inline-flex items-center gap-2 px-3 py-1 mb-5 rounded-full border border-primary/25 bg-primary/[0.09] backdrop-blur-sm text-primary text-[11.5px] font-medium tracking-wide shadow-[0_0_24px_rgba(124,92,255,0.12)]">
          <Sparkles className="w-3.5 h-3.5" />
          <span>AI Clip Studio · NLE Timeline · Viral Captions</span>
        </div>

        {/* Catch Logo Mark */}
        <div className="w-11 h-11 mb-4 shrink-0 flex items-center justify-center rounded-2xl bg-gradient-to-b from-white/[0.08] to-white/[0.02] border border-white/[0.12] shadow-[0_8px_28px_rgba(0,0,0,0.45)]">
          <CatchLogo size={24} className="text-text" />
        </div>

        {/* Subtitle */}
        <p className="text-[14.5px] sm:text-[15.5px] text-text-secondary font-normal leading-relaxed max-w-[540px]">
          Turn long recordings, podcasts, and YouTube videos into ranked, captioned short-form clips ready to publish.
        </p>

        {/* Capability Chips */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-[12px] text-text-tertiary">
          <span className="inline-flex items-center gap-1.5">
            <Film className="w-3.5 h-3.5 text-text-3" />
            <span>MP4 · MOV · MKV · MP3 · WAV</span>
          </span>
          <span className="hidden sm:inline text-white/15">•</span>
          <span className="inline-flex items-center gap-1.5">
            <FolderOpen className="w-3.5 h-3.5 text-text-3" />
            <span>Drag & drop files</span>
          </span>
          <span className="hidden sm:inline text-white/15">•</span>
          <span className="inline-flex items-center gap-1.5">
            <Captions className="w-3.5 h-3.5 text-text-3" />
            <span>Word-by-word captions</span>
          </span>
        </div>

        {/* Scroll CTA */}
        <button
          type="button"
          onClick={scrollToHowItWorks}
          className="mt-5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] text-text-secondary hover:text-text hover:bg-hover-fill transition-colors cursor-pointer"
        >
          <span>See how it works</span>
          <ArrowDown className="w-3.5 h-3.5" />
        </button>

        {/* Mini Studio Preview Showcase */}
        <div className="w-full max-w-[920px] mt-8 rounded-2xl border border-white/[0.10] bg-panel/85 backdrop-blur-xl shadow-[0_24px_80px_rgba(0,0,0,0.55),0_0_0_1px_rgba(124,92,255,0.08)] overflow-hidden text-left relative">
          {/* Subtle top luminous highlight */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-primary/50 to-transparent"
          />

          {/* Window Chrome */}
          <div className="h-9 px-4 border-b border-line bg-recessed/75 flex items-center justify-between">
            <div className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-white/15" />
              <span className="w-2.5 h-2.5 rounded-full bg-white/15" />
              <span className="w-2.5 h-2.5 rounded-full bg-white/15" />
            </div>
            <span className="text-[11px] font-medium text-text-tertiary tracking-wide">
              Catch Studio — Sequence 01
            </span>
            <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/25 text-emerald-400 text-[10.5px] font-semibold">
              9.4 Viral Score
            </span>
          </div>

          {/* Preview Body */}
          <div className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-12 gap-4">
            {/* Left: Ranked Clip Cards */}
            <div className="md:col-span-5 space-y-2.5">
              <div className="rounded-xl border border-primary/40 bg-primary/[0.09] p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-semibold text-primary">Clip #1 · Hook</span>
                  <span className="text-[11px] font-mono text-text-secondary tabular-nums">00:42</span>
                </div>
                <p className="text-[12.5px] text-text font-medium leading-snug">
                  “Most editors waste three hours trimming pauses that AI cuts in seconds.”
                </p>
              </div>
              <div className="rounded-xl border border-line bg-card/60 p-3.5 opacity-85">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-[11px] font-semibold text-text-secondary">Clip #2 · Insight</span>
                  <span className="text-[11px] font-mono text-text-tertiary tabular-nums">00:34</span>
                </div>
                <p className="text-[12px] text-text-secondary leading-snug">
                  “Here is the exact framing shift that doubled retention on every short.”
                </p>
              </div>
            </div>

            {/* Right: Caption + Waveform Timeline Preview */}
            <div className="md:col-span-7 flex flex-col justify-between gap-3 rounded-xl border border-line bg-recessed/80 p-3.5">
              {/* Simulated Video Caption Pill */}
              <div className="flex-1 min-h-[88px] rounded-lg bg-gradient-to-br from-[#1C182D] via-[#13151E] to-[#101219] border border-white/[0.06] flex flex-col items-center justify-center px-4 py-3 text-center relative overflow-hidden">
                <div className="absolute top-2 left-2.5 text-[10px] font-mono text-text-tertiary tabular-nums">
                  00:00:14:08
                </div>
                <div className="text-[16px] sm:text-[18px] font-bold tracking-tight text-white">
                  AI cuts the{" "}
                  <span className="px-1.5 py-0.5 rounded-md bg-primary text-white shadow-[0_0_22px_rgba(124,92,255,0.6)]">
                    dead air
                  </span>{" "}
                  instantly
                </div>
                <div className="text-[10.5px] text-text-tertiary mt-1.5">
                  Word-by-word animated caption preview
                </div>
              </div>

              {/* Waveform Track */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <span className="px-1.5 py-0.5 rounded bg-primary/20 text-primary text-[9.5px] font-semibold">V2</span>
                  <div className="flex-1 flex items-center gap-1">
                    <span className="h-4 px-2 rounded bg-primary/25 border border-primary/35 text-[9.5px] text-text flex items-center">AI cuts</span>
                    <span className="h-4 px-2 rounded bg-primary/25 border border-primary/35 text-[9.5px] text-text flex items-center">the dead air</span>
                    <span className="h-4 px-2 rounded bg-primary/25 border border-primary/35 text-[9.5px] text-text flex items-center">instantly</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400 text-[9.5px] font-semibold">A1</span>
                  <div className="flex-1 h-7 rounded bg-black/25 border border-white/[0.05] px-2 flex items-center gap-[3px] relative overflow-hidden">
                    {WAVEFORM_BARS.map((h, i) => (
                      <span
                        key={i}
                        style={{ height: `${Math.max(18, Math.round(h * 0.8))}%` }}
                        className={`flex-1 rounded-full ${
                          i >= 11 && i <= 15 ? "bg-primary" : "bg-emerald-400/55"
                        }`}
                      />
                    ))}
                    <span className="absolute top-0 bottom-0 left-[38%] w-[2px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)]" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Highlights Strip */}
        <div className="w-full max-w-[920px] mt-8 grid grid-cols-2 md:grid-cols-4 gap-3">
          {HIGHLIGHTS.map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.label}
                className="flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl border border-white/[0.06] bg-white/[0.02] text-[12px] text-text-secondary"
              >
                <Icon className="w-3.5 h-3.5 text-primary shrink-0" />
                <span className="truncate">{item.label}</span>
              </div>
            );
          })}
        </div>
      </section>

      {/* How It Works Section */}
      <section
        id="how-it-works"
        className="w-full max-w-[1040px] mx-auto px-6 py-16 border-t border-line"
      >
        <div className="text-center max-w-[540px] mx-auto mb-10">
          <p className="text-[11.5px] font-semibold uppercase tracking-[0.12em] text-primary mb-2">
            Workflow
          </p>
          <h2 className="text-[24px] sm:text-[28px] font-semibold tracking-tight text-text">
            From raw video to viral clip in 3 steps
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {STEPS.map((step) => {
            const Icon = step.icon;
            return (
              <div
                key={step.num}
                className="rounded-2xl border border-line bg-card/65 hover:bg-card hover:border-primary/35 p-5 transition-all"
              >
                <div className="flex items-center justify-between mb-4">
                  <div className="w-9 h-9 rounded-xl bg-primary/12 border border-primary/25 text-primary flex items-center justify-center">
                    <Icon className="w-4 h-4" />
                  </div>
                  <span className="text-[11px] font-mono font-semibold text-text-tertiary">
                    {step.num}
                  </span>
                </div>
                <h3 className="text-[15px] font-semibold text-text mb-1.5">
                  {step.title}
                </h3>
                <p className="text-[13px] text-text-secondary leading-relaxed">
                  {step.description}
                </p>
              </div>
            );
          })}
        </div>

        {/* Quick Workspace Shortcuts */}
        <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/studio"
            className="h-10 px-5 rounded-full border border-white/[0.12] bg-card hover:bg-card-hover text-text text-[13px] font-medium inline-flex items-center gap-2 transition-colors"
          >
            <span>Open Studio</span>
            <ArrowRight className="w-3.5 h-3.5 text-text-secondary" />
          </Link>
          <Link
            href="/captions"
            className="h-10 px-5 rounded-full border border-primary/30 bg-primary/10 hover:bg-primary/15 text-text text-[13px] font-medium inline-flex items-center gap-2 transition-colors"
          >
            <Captions className="w-3.5 h-3.5 text-primary" />
            <span>Open Caption Editor</span>
          </Link>
        </div>

        {/* Minimal Footer */}
        <footer className="mt-14 pt-6 border-t border-white/[0.06] flex flex-col sm:flex-row items-center justify-between gap-2 text-[12px] text-text-tertiary">
          <div className="flex items-center gap-2">
            <CatchLogo size={15} className="text-text-secondary" />
            <span>Catch · AI Clip Studio</span>
          </div>
          <span>Upload local footage or paste a YouTube link to start clipping.</span>
        </footer>
      </section>
    </div>
  );
}

