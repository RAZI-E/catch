"use client";

import React from "react";
import { Eye, Layers, Loader2, MousePointerClick, Plus, RefreshCw, Sparkles, Trash2, Type } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ObjectSelectionPoint {
  x: number;
  y: number;
  label: 1 | 0;
}

export interface BehindTextLayer {
  id: string;
  text: string;
  font: "inter_black" | "playfair_italic" | "condensed";
  sizePct: number;
  color: string;
  posX: number;
  posY: number;
  opacity: number;
  uppercase: boolean;
  startSec: number;
  endSec: number;
}

export interface ObjectSelectionConfig {
  enabled: boolean;
  mode: "auto_subject" | "point_select";
  points: ObjectSelectionPoint[];
  expand: number;
  feather: number;
  captionsBehindSubject: boolean;
  behindTextLayers: BehindTextLayer[];
}

export const DEFAULT_OBJECT_SELECTION: ObjectSelectionConfig = {
  enabled: false,
  mode: "auto_subject",
  points: [],
  expand: 0,
  feather: 2,
  captionsBehindSubject: false,
  behindTextLayers: [],
};

interface ObjectSelectionPanelProps {
  value: ObjectSelectionConfig;
  onChange: (next: ObjectSelectionConfig) => void;
  isSelectingObject: boolean;
  onToggleSelectObjectTool: () => void;
  showMaskOverlay: boolean;
  onToggleShowMaskOverlay: () => void;
  isSegmenting: boolean;
  isTrackingVideo: boolean;
  trackProgressPct: number;
  hasTrackedVideo: boolean;
  coveragePct: number | null;
  engineLabel: string | null;
  onRunAutoSelect: () => void;
  onRefreshCutout: () => void;
  onTrackFullVideo: () => void;
  onAddBehindText: () => void;
  clipDuration: number;
}

const SWATCHES = ["#FFFFFF", "#B8FF3C", "#F59E0B", "#EF4444", "#38BDF8"];

export const ObjectSelectionPanel: React.FC<ObjectSelectionPanelProps> = ({
  value,
  onChange,
  isSelectingObject,
  onToggleSelectObjectTool,
  showMaskOverlay,
  onToggleShowMaskOverlay,
  isSegmenting,
  isTrackingVideo,
  trackProgressPct,
  hasTrackedVideo,
  coveragePct,
  engineLabel,
  onRunAutoSelect,
  onRefreshCutout,
  onTrackFullVideo,
  onAddBehindText,
  clipDuration,
}) => {
  const updateLayer = (id: string, patch: Partial<BehindTextLayer>) => {
    onChange({
      ...value,
      behindTextLayers: value.behindTextLayers.map((ly) =>
        ly.id === id ? { ...ly, ...patch } : ly
      ),
    });
  };

  const removeLayer = (id: string) => {
    onChange({
      ...value,
      behindTextLayers: value.behindTextLayers.filter((ly) => ly.id !== id),
    });
  };

  return (
    <section className="space-y-3 pt-2 border-t border-hairline/70">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-cyan-400" />
          <h3 className="text-12 font-semibold uppercase tracking-wider text-text-tertiary">
            4. Object Selection
          </h3>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={value.enabled}
          aria-label="Enable Object Selection"
          onClick={() => {
            const nextEnabled = !value.enabled;
            onChange({ ...value, enabled: nextEnabled });
            if (nextEnabled) onRunAutoSelect();
          }}
          className={cn(
            "relative inline-flex h-4 w-7 items-center rounded-full border transition-colors cursor-pointer",
            value.enabled
              ? "bg-cyan-500/80 border-cyan-400"
              : "bg-recessed border-hairline"
          )}
        >
          <span
            className={cn(
              "inline-block h-3 w-3 transform rounded-full bg-white transition-transform",
              value.enabled ? "translate-x-3.5" : "translate-x-0.5"
            )}
          />
        </button>
      </div>

      <p className="text-[10px] text-text-tertiary leading-relaxed">
        Separate any person or object with AI so you can place text or captions cleanly <strong className="text-text-secondary">between</strong> the foreground subject and background.
      </p>

      {/* Primary AI Selection Action Row */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={isSegmenting}
          onClick={onRunAutoSelect}
          className={cn(
            "h-8 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors",
            value.enabled && value.mode === "auto_subject"
              ? "bg-cyan-500/15 border-cyan-400/60 text-cyan-300"
              : "bg-recessed/70 border-hairline text-text-secondary hover:text-text"
          )}
        >
          {isSegmenting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
          <span>Auto Subject</span>
        </button>

        <button
          type="button"
          disabled={isSegmenting}
          onClick={onToggleSelectObjectTool}
          className={cn(
            "h-8 px-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors",
            isSelectingObject
              ? "bg-cyan-500/25 border-cyan-400 text-cyan-200 ring-1 ring-cyan-400/50"
              : value.enabled && value.mode === "point_select"
              ? "bg-cyan-500/15 border-cyan-400/50 text-cyan-300"
              : "bg-recessed/70 border-hairline text-text-secondary hover:text-text"
          )}
        >
          <MousePointerClick className="w-3.5 h-3.5" />
          <span>{isSelectingObject ? "Click Video..." : "Click Object"}</span>
        </button>
      </div>

      {value.enabled && (
        <div className="space-y-2.5">
          {/* Status / Full-Video Tracking Progress / Mask Overlay Bar */}
          <div className="space-y-1.5 px-2 py-1.5 rounded-lg bg-recessed/60 border border-hairline/80 text-[10px]">
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={cn(
                    "inline-block w-1.5 h-1.5 rounded-full shrink-0",
                    isTrackingVideo
                      ? "bg-amber-400 animate-pulse"
                      : hasTrackedVideo
                      ? "bg-emerald-400"
                      : "bg-cyan-400"
                  )}
                />
                <span className="text-text-secondary truncate">
                  {isTrackingVideo
                    ? `Extracting full video... ${trackProgressPct}%`
                    : isSegmenting
                    ? "Segmenting frame..."
                    : hasTrackedVideo
                    ? `Full video extracted (${coveragePct !== null ? `${coveragePct.toFixed(0)}%` : "ready"})`
                    : coveragePct !== null
                    ? `Frame selected (${coveragePct.toFixed(1)}%)`
                    : "Ready to extract"}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={onToggleShowMaskOverlay}
                  title="Toggle cyan selection mask highlight"
                  className={cn(
                    "px-1.5 py-0.5 rounded border text-[9.5px] font-medium flex items-center gap-1 cursor-pointer",
                    showMaskOverlay
                      ? "bg-cyan-500/20 border-cyan-400/50 text-cyan-300"
                      : "bg-card border-hairline text-text-muted hover:text-text"
                  )}
                >
                  <Eye className="w-2.5 h-2.5" />
                  <span>Mask</span>
                </button>
                <button
                  type="button"
                  disabled={isTrackingVideo || isSegmenting}
                  onClick={onTrackFullVideo}
                  title="Re-extract foreground across entire video"
                  className="p-1 rounded bg-card border border-hairline text-text-muted hover:text-text cursor-pointer"
                >
                  <RefreshCw className={cn("w-2.5 h-2.5", (isTrackingVideo || isSegmenting) && "animate-spin")} />
                </button>
              </div>
            </div>

            {isTrackingVideo && (
              <div className="w-full h-1.5 rounded-full bg-card overflow-hidden">
                <div
                  style={{ width: `${Math.max(4, Math.min(100, trackProgressPct))}%` }}
                  className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-300"
                />
              </div>
            )}
          </div>

          {value.mode === "point_select" && value.points.length > 0 && (
            <div className="flex items-center justify-between text-[10px] text-text-muted px-1">
              <span>{value.points.length} selection point{value.points.length > 1 ? "s" : ""} (Alt+Click to exclude)</span>
              <button
                type="button"
                onClick={() => onChange({ ...value, points: [], mode: "auto_subject" })}
                className="text-rose-400 hover:underline cursor-pointer"
              >
                Clear points
              </button>
            </div>
          )}

          {/* Edge Refinement: Feather & Expand */}
          <div className="grid grid-cols-2 gap-2 p-2 rounded-lg bg-recessed/40 border border-hairline/70">
            <div className="space-y-1">
              <div className="flex justify-between text-[10px] text-text-secondary">
                <span>Mask Feather</span>
                <span className="font-mono">{value.feather}px</span>
              </div>
              <input
                type="range"
                aria-label="Mask Feather"
                min={0}
                max={12}
                step={1}
                value={value.feather}
                onChange={(e) => onChange({ ...value, feather: Number(e.target.value) })}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-[10px] text-text-secondary">
                <span>Mask Expand</span>
                <span className="font-mono">{value.expand > 0 ? `+${value.expand}` : value.expand}px</span>
              </div>
              <input
                type="range"
                aria-label="Mask Expand"
                min={-10}
                max={10}
                step={1}
                value={value.expand}
                onChange={(e) => onChange({ ...value, expand: Number(e.target.value) })}
                className="w-full accent-cyan-400 cursor-pointer"
              />
            </div>
          </div>

          {/* Depth Routing: Put Captions Behind Subject */}
          <label className="flex items-center justify-between p-2 rounded-lg bg-recessed/60 border border-hairline/70 cursor-pointer text-11">
            <div>
              <span className="text-text-secondary font-medium block">Captions Behind Subject</span>
              <span className="text-[10px] text-text-tertiary">Place Viral Captions between background &amp; person</span>
            </div>
            <input
              type="checkbox"
              aria-label="Captions Behind Subject"
              checked={value.captionsBehindSubject}
              onChange={(e) => onChange({ ...value, captionsBehindSubject: e.target.checked })}
              className="w-4 h-4 accent-cyan-400 rounded cursor-pointer"
            />
          </label>

          {/* Behind-Subject Custom Display Text Layers */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-text-secondary flex items-center gap-1">
                <Type className="w-3 h-3 text-cyan-400" />
                <span>Text Behind Subject</span>
              </span>
              <button
                type="button"
                onClick={onAddBehindText}
                className="h-6 px-2 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-400/40 text-cyan-300 text-[10px] font-semibold flex items-center gap-1 cursor-pointer transition-colors"
              >
                <Plus className="w-3 h-3" />
                <span>Add Text</span>
              </button>
            </div>

            {value.behindTextLayers.length === 0 ? (
              <p className="text-[10px] text-text-tertiary">
                Click <strong className="text-text-secondary">+ Add Text</strong> to drop bold cinematic text right behind the selected person or object.
              </p>
            ) : (
              <div className="space-y-2">
                {value.behindTextLayers.map((ly) => (
                  <div
                    key={ly.id}
                    className="p-2.5 rounded-lg bg-card/70 border border-hairline space-y-2"
                  >
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={ly.text}
                        onChange={(e) => updateLayer(ly.id, { text: e.target.value })}
                        placeholder="BEHIND TEXT"
                        className="flex-1 h-7 px-2 rounded bg-recessed border border-hairline text-[11px] font-semibold text-text focus:outline-none focus:border-cyan-400"
                      />
                      <button
                        type="button"
                        onClick={() => removeLayer(ly.id)}
                        aria-label="Remove behind text"
                        className="p-1.5 rounded hover:bg-hover text-text-muted hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Font + Swatches */}
                    <div className="flex items-center justify-between gap-2">
                      <select
                        aria-label="Behind text font"
                        value={ly.font}
                        onChange={(e) =>
                          updateLayer(ly.id, { font: e.target.value as BehindTextLayer["font"] })
                        }
                        className="h-6 px-1.5 rounded bg-recessed border border-hairline text-[10px] text-text-secondary cursor-pointer"
                      >
                        <option value="inter_black">Bold Sans</option>
                        <option value="playfair_italic">Editorial Serif</option>
                        <option value="condensed">Condensed Impact</option>
                      </select>

                      <div className="flex items-center gap-1">
                        {SWATCHES.map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => updateLayer(ly.id, { color: hex })}
                            style={{ backgroundColor: hex }}
                            className={cn(
                              "w-4 h-4 rounded-full border cursor-pointer",
                              ly.color.toUpperCase() === hex ? "border-cyan-400 ring-1 ring-cyan-400" : "border-white/25"
                            )}
                            aria-label={`Color ${hex}`}
                          />
                        ))}
                      </div>
                    </div>

                    {/* Size, X, Y, Opacity */}
                    <div className="grid grid-cols-2 gap-x-2 gap-y-1.5 text-[10px]">
                      <label className="space-y-0.5">
                        <div className="flex justify-between text-text-muted">
                          <span>Size</span>
                          <span className="font-mono">{ly.sizePct}%</span>
                        </div>
                        <input
                          type="range"
                          min={6}
                          max={38}
                          step={1}
                          value={ly.sizePct}
                          onChange={(e) => updateLayer(ly.id, { sizePct: Number(e.target.value) })}
                          className="w-full accent-cyan-400 cursor-pointer"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <div className="flex justify-between text-text-muted">
                          <span>Opacity</span>
                          <span className="font-mono">{Math.round(ly.opacity * 100)}%</span>
                        </div>
                        <input
                          type="range"
                          min={0.15}
                          max={1}
                          step={0.05}
                          value={ly.opacity}
                          onChange={(e) => updateLayer(ly.id, { opacity: Number(e.target.value) })}
                          className="w-full accent-cyan-400 cursor-pointer"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <div className="flex justify-between text-text-muted">
                          <span>Pos X</span>
                          <span className="font-mono">{ly.posX}%</span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={95}
                          step={1}
                          value={ly.posX}
                          onChange={(e) => updateLayer(ly.id, { posX: Number(e.target.value) })}
                          className="w-full accent-cyan-400 cursor-pointer"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <div className="flex justify-between text-text-muted">
                          <span>Pos Y</span>
                          <span className="font-mono">{ly.posY}%</span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={95}
                          step={1}
                          value={ly.posY}
                          onChange={(e) => updateLayer(ly.id, { posY: Number(e.target.value) })}
                          className="w-full accent-cyan-400 cursor-pointer"
                        />
                      </label>
                    </div>

                    {/* Start / End Time */}
                    <div className="grid grid-cols-2 gap-2 text-[10px]">
                      <label className="flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-recessed border border-hairline/70">
                        <span className="text-text-muted">Start</span>
                        <input
                          type="number"
                          min={0}
                          max={Math.max(1, Number(clipDuration.toFixed(1)))}
                          step={0.1}
                          value={ly.startSec}
                          onChange={(e) => updateLayer(ly.id, { startSec: Math.max(0, Number(e.target.value)) })}
                          className="w-12 bg-transparent text-right font-mono text-text focus:outline-none"
                        />
                      </label>
                      <label className="flex items-center justify-between gap-1 px-1.5 py-0.5 rounded bg-recessed border border-hairline/70">
                        <span className="text-text-muted">End</span>
                        <input
                          type="number"
                          min={0.1}
                          max={Math.max(1, Number(clipDuration.toFixed(1)))}
                          step={0.1}
                          value={ly.endSec}
                          onChange={(e) => updateLayer(ly.id, { endSec: Math.max(ly.startSec + 0.2, Number(e.target.value)) })}
                          className="w-12 bg-transparent text-right font-mono text-text focus:outline-none"
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
