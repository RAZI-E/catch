"use client";

import React from "react";
import type { CaptionPreset } from "@/lib/captions/presets";
import type { ExportLayout } from "@/lib/types";
import { cn } from "@/lib/utils";

interface CaptionTemplateCardProps {
  preset: CaptionPreset;
  selected: boolean;
  layout: ExportLayout;
  accentColor?: string | null;
  onSelect: () => void;
}

export const CaptionTemplateCard: React.FC<CaptionTemplateCardProps> = ({
  preset,
  selected,
  layout,
  accentColor,
  onSelect,
}) => {
  const effectiveAccent = accentColor || preset.activeWordColor;
  const isSwissLight = preset.id === "swiss_impact" && layout === "card_white";

  if (!preset.burnCaptions) {
    return (
      <button
        type="button"
        onClick={onSelect}
        className={cn(
          "w-full px-3 py-2.5 rounded-xl border text-left transition-all cursor-pointer flex items-center justify-between",
          selected
            ? "bg-primary/12 border-primary ring-1 ring-primary/40 text-text shadow-[0_0_16px_rgba(124,92,255,0.16)]"
            : "bg-white/[0.025] border-white/[0.07] text-text-secondary hover:bg-white/[0.05]"
        )}
      >
        <div>
          <div className={cn("text-12 font-semibold", selected ? "text-primary" : "text-text")}>
            {preset.name}
          </div>
          <div className="text-[10.5px] text-text-muted">Clean frame without captions</div>
        </div>
        <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-black/35 text-text-tertiary">
          Off
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      data-testid={`look-card-${preset.id}`}
      onClick={onSelect}
      className={cn(
        "w-full rounded-xl border overflow-hidden text-left transition-all cursor-pointer flex flex-col",
        selected
          ? "border-primary ring-1 ring-primary/50 bg-primary/10 shadow-[0_0_18px_rgba(124,92,255,0.22)]"
          : "border-white/[0.08] bg-white/[0.025] hover:bg-white/[0.05] hover:border-white/[0.14]"
      )}
    >
      {/* Header Row: Title + #Number */}
      <div className="px-2.5 pt-2 pb-1.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className={cn("text-[11.5px] font-semibold truncate", selected ? "text-primary" : "text-text")}>
            {preset.name}
          </span>
          {preset.lookNumber !== undefined && (
            <span className="text-[10px] font-mono text-text-tertiary shrink-0">#{preset.lookNumber}</span>
          )}
        </div>
        {selected && <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />}
      </div>

      {/* Visual Mini-Specimen Stage */}
      <div
        className={cn(
          "mx-2.5 h-[66px] rounded-lg px-2.5 flex flex-col justify-center items-center relative overflow-hidden select-none border border-white/[0.06]",
          isSwissLight
            ? "bg-[#F8FAFC] text-[#0B0B0B]"
            : "bg-gradient-to-br from-[#0A0C10] via-[#12151E] to-[#080A0E] text-white"
        )}
      >
        {preset.id === "kinetic_lime" && (
          <div className="text-center leading-[0.95] tracking-tight">
            <div style={{ fontFamily: '"Inter", sans-serif' }} className="text-[10px] font-bold text-white/95">
              TOP CREATORS
            </div>
            <div
              style={{
                fontFamily: '"Inter ExtraBold", sans-serif',
                color: effectiveAccent,
                textShadow: "0 2px 6px rgba(0,0,0,0.55)",
              }}
              className="text-[17px] font-extrabold tracking-tighter"
            >
              100% WIN
            </div>
          </div>
        )}

        {preset.id === "cinematic_depth" && (
          <div className="text-center leading-none">
            <div
              style={{
                fontFamily: '"Inter ExtraBold", sans-serif',
                textShadow: "0 0 10px rgba(255,255,255,0.65), 0 0 22px rgba(255,255,255,0.35)",
              }}
              className="text-[18px] font-extrabold tracking-tight text-white uppercase"
            >
              JUST
            </div>
            <div
              style={{ fontFamily: '"Playfair Display", serif', color: effectiveAccent }}
              className="text-[12px] italic -mt-0.5"
            >
              start small
            </div>
          </div>
        )}

        {preset.id === "editorial_minimal" && (
          <div className="text-center leading-[1.0] tracking-tight text-white">
            <span style={{ fontFamily: '"Inter", sans-serif' }} className="text-[12px] font-bold">
              Build it{" "}
            </span>
            <span
              style={{ fontFamily: '"Playfair Display", serif', color: effectiveAccent }}
              className="text-[13px] italic"
            >
              calmly
            </span>
            <br />
            <span style={{ fontFamily: '"Inter", sans-serif' }} className="text-[12px] font-bold">
              every single day
            </span>
          </div>
        )}

        {preset.id === "swiss_impact" && (
          <div className="text-center leading-none flex flex-col items-center justify-center">
            <div
              style={{
                fontFamily: '"Caveat SemiBold", cursive',
                color: isSwissLight
                  ? accentColor && accentColor.toUpperCase() !== "#FFFFFF"
                    ? accentColor
                    : "#0B0B0B"
                  : effectiveAccent,
              }}
              className="text-[13px] leading-none"
            >
              how do you
            </div>
            <div
              style={{ fontFamily: '"Inter ExtraBold", sans-serif' }}
              className={cn(
                "text-[16px] font-extrabold tracking-tighter leading-none",
                isSwissLight ? "text-[#0B0B0B]" : "text-white"
              )}
            >
              SCALE?
            </div>
          </div>
        )}

        {preset.id === "metal_slam_script" && (
          <div className="text-center leading-[0.9] flex flex-col items-center">
            <div
              style={{
                fontFamily: '"Inter Black", sans-serif',
                WebkitTextStroke: "0.8px #0B0B0B",
                paintOrder: "stroke fill",
              }}
              className="text-[14px] font-black tracking-tight text-[#F1F5F9] uppercase"
            >
              WATCH THIS
            </div>
            <div
              style={{
                fontFamily: '"Caveat SemiBold", cursive',
                color: "#22C55E",
                textShadow: "0 0 12px rgba(34,197,94,0.45)",
              }}
              className="text-[17px] leading-none -mt-0.5"
            >
              Incredible Trick
            </div>
          </div>
        )}

        {preset.id === "soft_glow" && (
          <div
            style={{
              fontFamily: '"Inter", sans-serif',
              textShadow: "0 0 10px rgba(255,255,255,0.85), 0 0 22px rgba(255,255,255,0.45)",
            }}
            className="text-center text-[13px] font-bold leading-tight text-white lowercase"
          >
            watch this incredible
            <br />
            trick
          </div>
        )}

        {preset.id === "neon_caps_script" && (
          <div className="text-center leading-[0.95]">
            <div
              style={{
                fontFamily: '"Inter Black", sans-serif',
                color: "#FF2E54",
                textShadow: "0 0 10px rgba(255,46,84,0.85), 0 0 22px rgba(255,46,84,0.5)",
              }}
              className="text-[14px] font-black uppercase tracking-tight"
            >
              WATCH THIS
            </div>
            <div
              style={{
                fontFamily: '"Playfair Display", serif',
                textShadow: "0 0 10px rgba(255,46,84,0.55)",
              }}
              className="text-[14px] italic font-bold text-white -mt-0.5"
            >
              incredible trick
            </div>
          </div>
        )}

        {preset.id === "italic_ice_caps" && (
          <div className="text-center leading-[0.95]">
            <div
              style={{
                fontFamily: '"Inter Black", sans-serif',
                color: "#38BDF8",
                textShadow: "0 0 10px rgba(56,189,248,0.8), 0 0 22px rgba(56,189,248,0.45)",
              }}
              className="text-[14px] font-black uppercase tracking-tight"
            >
              ICE COLD
            </div>
            <div
              style={{ fontFamily: '"Playfair Display", serif' }}
              className="text-[13px] italic font-bold text-white -mt-0.5"
            >
              precision edit
            </div>
          </div>
        )}

        {preset.id === "jumping_box" && (
          <div className="flex items-center gap-1 text-[13px] font-black uppercase tracking-tight">
            <span style={{ fontFamily: '"Inter Black", sans-serif' }} className="text-white">
              HOLD
            </span>
            <span
              style={{ fontFamily: '"Inter Black", sans-serif', backgroundColor: "#2BF82A" }}
              className="px-1.5 py-0.5 rounded-[5px] text-[#0B0B0B] leading-none"
            >
              ATTENTION
            </span>
          </div>
        )}

        {preset.id === "bouncy_word" && (
          <div
            style={{
              fontFamily: '"Inter Black", sans-serif',
              color: "#FDE047",
              WebkitTextStroke: "1.6px #0B0B0B",
              paintOrder: "stroke fill",
              textShadow: "2px 4px 0 #0B0B0B",
              transform: "rotate(-3deg)",
            }}
            className="text-[20px] font-black uppercase tracking-tight"
          >
            BOOM!
          </div>
        )}

        {preset.id === "yellow_highlighter" && (
          <div className="px-2.5 py-1 rounded-lg bg-[#FFFDF5] text-[#111827] text-[11.5px] font-bold shadow-md flex items-center gap-1">
            <span>This is</span>
            <span className="px-1 rounded bg-[#FACC15] text-[#111827]">key</span>
            <span>to grow</span>
          </div>
        )}

        {preset.id === "underline_sweep" && (
          <div className="text-[12.5px] font-bold text-white flex items-center gap-1">
            <span>Learn the</span>
            <span className="text-[#38BDF8] underline decoration-2 underline-offset-2">exact</span>
            <span>method</span>
          </div>
        )}

        {preset.id === "chat_bubble" && (
          <div className="px-3 py-1 rounded-2xl bg-[#007AFF] text-white text-[11.5px] font-bold shadow-md">
            Wait until you see this
          </div>
        )}

        {preset.id === "tri_color_pop" && (
          <div
            style={{
              fontFamily: '"Inter Black", sans-serif',
              WebkitTextStroke: "1px #0B0B0B",
              paintOrder: "stroke fill",
            }}
            className="text-[13px] font-black uppercase tracking-tight flex items-center gap-1"
          >
            <span className="text-[#2BF82A]">FAST</span>
            <span className="text-[#FDFA14]">VIRAL</span>
            <span className="text-[#FF3B30]">HOOKS</span>
          </div>
        )}

        {preset.id === "gold_serif_halo" && (
          <div className="text-center leading-tight">
            <span style={{ fontFamily: '"Inter", sans-serif' }} className="text-[12px] font-bold text-white">
              Pure{" "}
            </span>
            <span
              style={{
                fontFamily: '"Playfair Display", serif',
                color: "#F6D365",
                textShadow: "0 0 12px rgba(246,211,101,0.75)",
              }}
              className="text-[15px] italic font-bold"
            >
              luxury
            </span>
            <span style={{ fontFamily: '"Inter", sans-serif' }} className="text-[12px] font-bold text-white">
              {" "}feel
            </span>
          </div>
        )}

        {preset.id === "ghost_stack" && (
          <div className="text-center text-[11.5px] font-bold leading-tight">
            <span className="text-white">Every word </span>
            <span className="text-white/35">lights up</span>
            <br />
            <span className="text-white/35">as you speak</span>
          </div>
        )}
      </div>

      {/* Footer Tags Row */}
      <div className="px-2.5 py-1.5 flex items-center gap-1 flex-wrap">
        {preset.tags.map((tag) => (
          <span
            key={tag}
            className="px-1.5 py-0.5 rounded-md bg-white/[0.06] text-[9.5px] font-medium text-text-secondary"
          >
            {tag}
          </span>
        ))}
      </div>
    </button>
  );
};
