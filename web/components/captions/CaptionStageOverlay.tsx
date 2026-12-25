"use client";

import React from "react";
import type { CaptionEvent, CaptionPlan, WordToken } from "@/lib/captions/roles";
import type { PosterCardLayout } from "@/lib/captions/posterLayout";
import type { ExportLayout, TextAnimationStyle } from "@/lib/types";

interface CaptionStageOverlayProps {
  plan: CaptionPlan;
  activeEvent: CaptionEvent | null;
  activeFlatPosterBeat?: PosterCardLayout | null;
  stageWidth: number;
  playhead: number;
  layout: ExportLayout;
  glowEnabled?: boolean;
  glowColor?: string;
  textAnimation?: TextAnimationStyle;
  mixedSerifHero?: boolean;
  moveMode?: "off" | "word" | "line";
  onStartDragCaption?: (
    e: React.PointerEvent,
    target: { kind: "word"; token: WordToken } | { kind: "line"; event: CaptionEvent }
  ) => void;
}

export const CaptionStageOverlay: React.FC<CaptionStageOverlayProps> = ({
  plan,
  activeEvent,
  activeFlatPosterBeat,
  stageWidth,
  playhead,
  layout,
  glowEnabled,
  glowColor = "#FFFFFF",
  textAnimation = "default",
  mixedSerifHero = false,
  moveMode = "off",
  onStartDragCaption,
}) => {
  if (stageWidth <= 0) return null;

  if (activeFlatPosterBeat) {
    const fpScale = stageWidth / Math.max(1, activeFlatPosterBeat.playResX);
    const fontPx = Math.max(10, activeFlatPosterBeat.cssFontSizePx * fpScale);
    const isAccum = activeFlatPosterBeat.reveal === "word_accumulate";
    const assAlign = activeFlatPosterBeat.assAlign;
    const bbox = activeFlatPosterBeat.bbox;

    return (
      <div
        key={activeFlatPosterBeat.id}
        data-testid="flat-poster-overlay"
        data-flat-poster-align={activeFlatPosterBeat.placement}
        data-flat-poster-color={activeFlatPosterBeat.textColor}
        data-poster-bbox={JSON.stringify({
          left: Math.round(bbox.left),
          top: Math.round(bbox.top),
          right: Math.round(bbox.right),
          bottom: Math.round(bbox.bottom),
          fontSizePx: activeFlatPosterBeat.cssFontSizePx,
          assFontSizePx: activeFlatPosterBeat.assFontSizePx,
        })}
        className="absolute inset-0 pointer-events-none z-30"
      >
        {activeFlatPosterBeat.lines.map((ln) => {
          // Exact 1:1 baseline alignment with Inter-Black hhea ascent (1984 / 2048 = 0.96875)
          const lineTopPx = (ln.baselineY - 0.96875 * activeFlatPosterBeat.cssFontSizePx) * fpScale;
          const lineLeftPx = ln.x * fpScale;
          const alignTransform = assAlign === 5 ? "translateX(-50%)" : "none";
          const textAlignCss = assAlign === 5 ? "center" : "left";

          return (
            <div
              key={ln.lineIndex}
              data-testid={`flat-poster-line-${ln.lineIndex}`}
              style={{
                position: "absolute",
                left: `${lineLeftPx.toFixed(2)}px`,
                top: `${lineTopPx.toFixed(2)}px`,
                transform: alignTransform,
                textAlign: textAlignCss,
                lineHeight: 1.21,
                fontFamily: '"Inter Black", "Inter", sans-serif',
                fontWeight: 900,
                fontSize: `${fontPx.toFixed(2)}px`,
                letterSpacing: `${activeFlatPosterBeat.trackingEm}em`,
                color: activeFlatPosterBeat.textColor,
                textShadow: "none",
                WebkitTextStroke: "0px",
                filter: "none",
                whiteSpace: "nowrap",
              }}
            >
              {ln.tokens.map((tok, wIdx) => {
                const visible = !isAccum || tok.seqIndex === 0 || playhead >= tok.start;
                return (
                  <span
                    key={tok.seqIndex}
                    style={{
                      opacity: visible ? 1 : 0,
                      textShadow: "none",
                      WebkitTextStroke: "0px",
                      filter: "none",
                    }}
                  >
                    {wIdx > 0 ? " " : ""}
                    {tok.text}
                  </span>
                );
              })}
            </div>
          );
        })}
      </div>
    );
  }

  if (!activeEvent) return null;

  const pxScale = stageWidth / Math.max(1, plan.playResX);
  const scaledBasePx = plan.baseFontPx * pxScale;
  const tid = activeEvent.templateId;

  const trackingCss =
    tid === "kinetic_lime"
      ? "-0.035em"
      : tid === "editorial_minimal"
        ? "-0.025em"
        : tid === "swiss_impact"
          ? "-0.045em"
          : "-0.015em";

  const activeWordMode = activeEvent.activeWordMode || "none";
  // Word-by-word sentence formation across ALL looks & animations for retention
  // (ghost_stack keeps upcoming words softly dimmed until spoken instead of hidden)
  const progressiveReveal = activeWordMode !== "dim_until_spoken";
  const isLightMatte = activeEvent.plainBgTone === "light";
  const hasKineticPop = Boolean(activeEvent.motion?.popScaleStartPct);
  const hasContainerPill = Boolean(activeEvent.containerBgColor);
  const resolvedGlowHex =
    glowColor && /^#[0-9A-Fa-f]{6}$/.test(glowColor.trim()) && glowColor.trim().toUpperCase() !== "#FFFFFF"
      ? glowColor.trim().toUpperCase()
      : activeEvent.defaultGlowColor ||
        (glowColor && /^#[0-9A-Fa-f]{6}$/.test(glowColor.trim()) ? glowColor.trim().toUpperCase() : "#FFFFFF");
  const effectiveGlowOn =
    glowEnabled !== undefined
      ? glowEnabled
      : Boolean(activeEvent.defaultGlowColor) ||
        (tid === "cinematic_depth" && !isLightMatte) ||
        activeEvent.plainBgTone === "dark";

  const strokePxScaled = activeEvent.strokeWidthPx ? Math.max(0.8, activeEvent.strokeWidthPx * pxScale * 1.4) : 0;
  const shadowYScaled = activeEvent.shadowOffsetY ? Math.max(1.5, activeEvent.shadowOffsetY * pxScale * 1.8) : 0;
  const strokeColorCss = activeEvent.strokeColor || "#0B0B0B";

  const tokenTextShadow = (isBoxActive: boolean): string => {
    if (isBoxActive || hasContainerPill) {
      return "none";
    }
    if (shadowYScaled > 0) {
      return `${(shadowYScaled * 0.55).toFixed(1)}px ${shadowYScaled.toFixed(1)}px 0 ${strokeColorCss}, 0 4px 14px rgba(0,0,0,0.55)`;
    }
    if (effectiveGlowOn) {
      const bloom = `0 0 12px ${resolvedGlowHex}B3, 0 0 28px ${resolvedGlowHex}66`;
      return isLightMatte ? bloom : `${bloom}, 0 2px 10px rgba(0,0,0,0.58)`;
    }
    if (isLightMatte || (tid === "swiss_impact" && layout === "card_white")) {
      return "none";
    }
    return "0 2px 10px rgba(0,0,0,0.58)";
  };

  // Determine the single currently active spoken word index for box / highlight / underline modes
  const activeWordGlobalIdx = (() => {
    if (activeWordMode === "none" || activeWordMode === "dim_until_spoken") return -1;
    const allWords = activeEvent.words || [];
    if (!allWords.length) return -1;
    let idx = allWords.findIndex((w) => playhead >= w.start && playhead <= w.end);
    if (idx < 0) {
      for (let i = allWords.length - 1; i >= 0; i--) {
        if (playhead >= allWords[i].start) {
          idx = i;
          break;
        }
      }
    }
    return idx < 0 ? 0 : idx;
  })();

  // Evaluate subtle 70ms pop scale on kinetic/plain-background beats cleanly from playhead
  const popAgeMs = Math.max(0, (playhead - activeEvent.start) * 1000);
  const popStart = activeEvent.motion?.popScaleStartPct ?? 100;
  const popDurMs = activeEvent.motion?.popMs ?? 70;
  const popScale =
    hasKineticPop && popAgeMs < popDurMs
      ? (popStart + (100 - popStart) * (popAgeMs / Math.max(1, popDurMs))) / 100
      : 1;

  const wordAnimClass =
    textAnimation === "flicker_in"
      ? "catch-anim-flicker-in"
      : textAnimation === "typewriter_slide"
        ? "catch-anim-typewriter-slide"
        : textAnimation === "focus_pull"
          ? "catch-anim-focus-pull"
          : textAnimation === "bounce_pop"
            ? "catch-anim-bounce-pop"
            : textAnimation === "slide_blur"
              ? "catch-anim-slide-blur"
              : !hasKineticPop
                ? "catch-anim-word-reveal"
                : "";

  const isMoveLine = moveMode === "line";
  const isMoveWord = moveMode === "word";

  return (
    <div
      key={activeEvent.id}
      data-plain-bg-tone={activeEvent.plainBgTone || undefined}
      data-text-animation={textAnimation}
      data-testid="caption-stage-active-event"
      onPointerDown={
        isMoveLine && onStartDragCaption
          ? (e) => {
              e.stopPropagation();
              onStartDragCaption(e, { kind: "line", event: activeEvent });
            }
          : undefined
      }
      style={{
        left: `${activeEvent.xPct}%`,
        top: `${activeEvent.yPct}%`,
        transform: `translate(-50%, -50%) scale(${popScale.toFixed(4)})${activeEvent.tiltDeg ? ` rotate(${activeEvent.tiltDeg}deg)` : ""}`,
        textAlign: "center",
        maxWidth: "90%",
      }}
      className={
        isMoveLine
          ? "absolute z-30 flex flex-col items-center pointer-events-auto cursor-grab active:cursor-grabbing rounded-lg px-2 py-1 border border-dashed border-primary/80 bg-primary/15 hover:bg-primary/20 select-none touch-none shadow-[0_0_16px_rgba(139,92,246,0.28)]"
          : "absolute pointer-events-none z-30 flex flex-col items-center"
      }
    >
      <div
        className="flex flex-col items-center"
        style={
          hasContainerPill
            ? {
                backgroundColor: activeEvent.containerBgColor,
                borderRadius: `${Math.max(8, Math.round(14 * pxScale * 2.2))}px`,
                padding: `${Math.max(4, Math.round(8 * pxScale * 2.2))}px ${Math.max(8, Math.round(16 * pxScale * 2.2))}px`,
                boxShadow: "0 6px 20px rgba(0,0,0,0.38)",
              }
            : undefined
        }
      >
      {activeEvent.lines.map((lineWords, lineIdx) => {
        const linePrevCount = activeEvent.lines
          .slice(0, lineIdx)
          .reduce((acc, ln) => acc + ln.length, 0);

        return (
          <div
            key={lineIdx}
            style={{ lineHeight: activeEvent.leading }}
            className="whitespace-nowrap"
          >
            {lineWords.map((tok, wIdx) => {
              const globalWordIdx = linePrevCount + wIdx;
              const isSpokenOrCurrent = globalWordIdx === 0 || playhead >= tok.start;
              const isRevealed =
                moveMode !== "off" || !progressiveReveal || isSpokenOrCurrent;
              const isDimmedUpcoming =
                activeWordMode === "dim_until_spoken" &&
                moveMode === "off" &&
                globalWordIdx > 0 &&
                playhead < tok.start;
              const isActiveSpoken = globalWordIdx === activeWordGlobalIdx;
              const isBoxActive = isActiveSpoken && (activeWordMode === "box" || activeWordMode === "highlight");
              const isUnderlineActive = isActiveSpoken && activeWordMode === "underline";
              const useMixedSerif = Boolean(
                mixedSerifHero && (tok.role === "accent" || tok.role === "hero")
              );
              const fontPx = Math.max(
                9,
                scaledBasePx * tok.fontSizeMult * (useMixedSerif ? 1.12 : 1)
              );
              const tokenColor = isBoxActive
                ? activeEvent.activeWordTextColor || "#0B0B0B"
                : isUnderlineActive
                  ? activeEvent.activeWordTextColor || tok.color
                  : tok.color;
              // Trigger per-word entrance animation the moment each word is spoken
              const shouldAnimateWord =
                moveMode === "off" &&
                isSpokenOrCurrent &&
                !isDimmedUpcoming &&
                Boolean(wordAnimClass);
              const moveClassName = isMoveWord
                ? "pointer-events-auto cursor-grab active:cursor-grabbing select-none touch-none rounded-md px-0.5 hover:bg-primary/30 hover:ring-1 hover:ring-primary/90 transition-colors"
                : "";
              const spanClassName = [moveClassName, shouldAnimateWord ? wordAnimClass : ""]
                .filter(Boolean)
                .join(" ");

              return (
                <React.Fragment key={`${tok.key}_${wIdx}_${textAnimation}`}>
                  {wIdx > 0 ? " " : ""}
                  <span
                    data-testid={`caption-stage-word-${wIdx}`}
                    onPointerDown={
                      isMoveWord && onStartDragCaption
                        ? (e) => {
                            e.stopPropagation();
                            onStartDragCaption(e, { kind: "word", token: tok });
                          }
                        : undefined
                    }
                    title={isMoveWord ? `Drag "${tok.text}" anywhere on screen` : undefined}
                    className={spanClassName || undefined}
                    style={{
                      fontFamily: useMixedSerif
                        ? '"Playfair Display", Georgia, serif'
                        : `"${tok.fontFamily}", sans-serif`,
                      fontWeight: useMixedSerif ? 700 : tok.weight,
                      fontStyle: useMixedSerif || tok.italic ? "italic" : "normal",
                      fontSize: `${fontPx.toFixed(2)}px`,
                      letterSpacing: useMixedSerif ? "-0.01em" : trackingCss,
                      color: tokenColor,
                      backgroundColor: isBoxActive ? activeEvent.activeWordBgColor : undefined,
                      borderRadius: isBoxActive ? `${Math.max(4, Math.round(6 * pxScale * 2))}px` : undefined,
                      padding: isBoxActive ? "0.03em 0.2em" : undefined,
                      textDecoration: isUnderlineActive ? "underline" : undefined,
                      textUnderlineOffset: isUnderlineActive ? "0.14em" : undefined,
                      textDecorationThickness: isUnderlineActive ? "0.11em" : undefined,
                      textDecorationColor: isUnderlineActive ? tokenColor : undefined,
                      WebkitTextStroke:
                        !isBoxActive && strokePxScaled > 0 ? `${strokePxScaled.toFixed(2)}px ${strokeColorCss}` : undefined,
                      paintOrder: !isBoxActive && strokePxScaled > 0 ? "stroke fill" : undefined,
                      textShadow: tokenTextShadow(isBoxActive),
                      opacity: !isRevealed ? 0 : isDimmedUpcoming ? 0.34 : 1,
                      display: "inline-block",
                      transformOrigin: "center bottom",
                      whiteSpace: hasKineticPop ? "pre" : undefined,
                    }}
                  >
                    {tok.text}
                  </span>
                </React.Fragment>
              );
            })}
          </div>
        );
      })}
      </div>
    </div>
  );
};
