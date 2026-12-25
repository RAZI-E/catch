"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronRight, Pipette, RotateCcw, Wand2 } from "lucide-react";
import {
  DEFAULT_COLOR_GRADE,
  INPUT_LUT_OPTIONS,
  type ColorGradeSettings,
  type InputLutId,
} from "@/lib/colorGrade";
import { cn } from "@/lib/utils";

interface LumetriColorPanelProps {
  value: ColorGradeSettings;
  onChange: (next: ColorGradeSettings) => void;
  onAutoCorrect: () => void;
  isPickingWhiteBalance: boolean;
  onToggleWhiteBalancePicker: () => void;
}

interface LumetriSliderRowProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue: number;
  trackGradient?: string;
  onChange: (v: number) => void;
}

const LumetriSliderRow: React.FC<LumetriSliderRowProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue,
  trackGradient,
  onChange,
}) => {
  const isModified = Math.abs(value - defaultValue) >= 0.05;
  return (
    <div className="grid grid-cols-[88px_1fr_42px] items-center gap-2 py-0.5">
      <button
        type="button"
        title={`Double-click to reset ${label}`}
        onDoubleClick={() => onChange(defaultValue)}
        className={cn(
          "text-left text-[11px] truncate select-none cursor-pointer transition-colors",
          isModified ? "text-text font-medium" : "text-text-secondary hover:text-text"
        )}
      >
        {label}
      </button>
      <div className="relative flex items-center h-4">
        {trackGradient && (
          <div
            className="absolute inset-x-0 h-[3px] rounded-full pointer-events-none opacity-85"
            style={{ background: trackGradient }}
          />
        )}
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          onDoubleClick={() => onChange(defaultValue)}
          className={cn(
            "w-full h-1.5 rounded-full cursor-pointer accent-primary relative z-10",
            trackGradient ? "bg-transparent appearance-none [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-primary [&::-webkit-slider-thumb]:shadow" : ""
          )}
        />
      </div>
      <button
        type="button"
        title={`Double-click to reset ${label}`}
        onDoubleClick={() => onChange(defaultValue)}
        className={cn(
          "text-right text-[10px] font-mono tabular-nums cursor-pointer",
          isModified ? "text-primary font-semibold" : "text-text-muted hover:text-text"
        )}
      >
        {value.toFixed(1)}
      </button>
    </div>
  );
};

export const LumetriColorPanel: React.FC<LumetriColorPanelProps> = ({
  value,
  onChange,
  onAutoCorrect,
  isPickingWhiteBalance,
  onToggleWhiteBalancePicker,
}) => {
  const [basicOpen, setBasicOpen] = useState(true);
  const [colorOpen, setColorOpen] = useState(true);
  const [lightOpen, setLightOpen] = useState(true);

  const patch = (partial: Partial<ColorGradeSettings>) => {
    onChange({ ...value, ...partial });
  };

  return (
    <section className="space-y-3" data-testid="lumetri-color-panel">
      {/* Basic Correction Header + Bypass Toggle */}
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-hairline">
        <button
          type="button"
          onClick={() => setBasicOpen((v) => !v)}
          className="flex items-center gap-1.5 text-12 font-semibold text-text cursor-pointer"
        >
          {basicOpen ? <ChevronDown className="w-3.5 h-3.5 text-text-muted" /> : <ChevronRight className="w-3.5 h-3.5 text-text-muted" />}
          <span>Basic Correction</span>
        </button>

        <button
          type="button"
          role="switch"
          aria-checked={value.enabled}
          aria-label="Toggle Basic Correction"
          onClick={() => patch({ enabled: !value.enabled })}
          className={cn(
            "relative inline-flex h-4 w-7 items-center rounded-full transition-colors cursor-pointer",
            value.enabled ? "bg-primary" : "bg-surface-2 border border-hairline"
          )}
        >
          <span
            className={cn(
              "inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform",
              value.enabled ? "translate-x-3.5" : "translate-x-0.5"
            )}
          />
        </button>
      </div>

      {basicOpen && (
        <div className={cn("space-y-3 transition-opacity", !value.enabled && "opacity-50")}>
          {/* Input LUT */}
          <div className="grid grid-cols-[72px_1fr] items-center gap-2">
            <label htmlFor="lumetri-input-lut" className="text-[11px] text-text-secondary">
              Input LUT
            </label>
            <select
              id="lumetri-input-lut"
              value={value.input_lut}
              onChange={(e) => patch({ input_lut: e.target.value as InputLutId, enabled: true })}
              className="w-full h-7 px-2 rounded-md bg-surface-2 border border-hairline text-[11px] text-text focus:outline-none focus:border-primary cursor-pointer"
            >
              {INPUT_LUT_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Auto + Reset Actions */}
          <div className="flex items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={onAutoCorrect}
              className="h-7 px-2.5 rounded-md bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] font-medium text-text flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Wand2 className="w-3 h-3 text-primary" />
              <span>Auto</span>
            </button>
            <button
              type="button"
              onClick={() => onChange({ ...DEFAULT_COLOR_GRADE })}
              className="h-7 px-2.5 rounded-md bg-surface-2 hover:bg-surface-3 border border-hairline text-[11px] font-medium text-text-secondary hover:text-text flex items-center gap-1 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          </div>

          {/* Intensity */}
          <LumetriSliderRow
            label="Intensity"
            value={value.intensity}
            min={0}
            max={100}
            step={1}
            defaultValue={50}
            onChange={(v) => patch({ intensity: v })}
          />

          {/* Color Section */}
          <div className="pt-2 border-t border-hairline/60 space-y-1.5">
            <button
              type="button"
              onClick={() => setColorOpen((v) => !v)}
              className="flex items-center gap-1 text-[11px] font-semibold text-text cursor-pointer"
            >
              {colorOpen ? <ChevronDown className="w-3 h-3 text-text-muted" /> : <ChevronRight className="w-3 h-3 text-text-muted" />}
              <span>Color</span>
            </button>

            {colorOpen && (
              <div className="space-y-1.5 pl-1">
                {/* White Balance Eyedropper */}
                <div className="grid grid-cols-[88px_1fr] items-center gap-2 py-0.5">
                  <span className="text-[11px] text-text-secondary">White Balance</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onToggleWhiteBalancePicker}
                      title="Click then pick a neutral white/gray area on the video"
                      className={cn(
                        "h-6 px-2 rounded border text-[10px] font-medium flex items-center gap-1 cursor-pointer transition-colors",
                        isPickingWhiteBalance
                          ? "bg-primary/20 border-primary text-primary"
                          : "bg-surface-2 border-hairline text-text-secondary hover:text-text"
                      )}
                    >
                      <Pipette className="w-3 h-3" />
                      <span>{isPickingWhiteBalance ? "Click video..." : "Pick"}</span>
                    </button>
                  </div>
                </div>

                <LumetriSliderRow
                  label="Temperature"
                  value={value.temperature}
                  min={-100}
                  max={100}
                  step={1}
                  defaultValue={0}
                  trackGradient="linear-gradient(90deg, #3b82f6 0%, #64748b 50%, #f59e0b 100%)"
                  onChange={(v) => patch({ temperature: v, enabled: true })}
                />
                <LumetriSliderRow
                  label="Tint"
                  value={value.tint}
                  min={-100}
                  max={100}
                  step={1}
                  defaultValue={0}
                  trackGradient="linear-gradient(90deg, #22c55e 0%, #64748b 50%, #d946ef 100%)"
                  onChange={(v) => patch({ tint: v, enabled: true })}
                />
                <LumetriSliderRow
                  label="Saturation"
                  value={value.saturation}
                  min={0}
                  max={200}
                  step={1}
                  defaultValue={100}
                  onChange={(v) => patch({ saturation: v, enabled: true })}
                />
              </div>
            )}
          </div>

          {/* Light Section */}
          <div className="pt-2 border-t border-hairline/60 space-y-1.5">
            <button
              type="button"
              onClick={() => setLightOpen((v) => !v)}
              className="flex items-center gap-1 text-[11px] font-semibold text-text cursor-pointer"
            >
              {lightOpen ? <ChevronDown className="w-3 h-3 text-text-muted" /> : <ChevronRight className="w-3 h-3 text-text-muted" />}
              <span>Light</span>
            </button>

            {lightOpen && (
              <div className="space-y-1.5 pl-1">
                <LumetriSliderRow
                  label="Exposure"
                  value={value.exposure}
                  min={-4}
                  max={4}
                  step={0.1}
                  defaultValue={0}
                  onChange={(v) => patch({ exposure: v, enabled: true })}
                />
                <LumetriSliderRow
                  label="Contrast"
                  value={value.contrast}
                  min={-100}
                  max={100}
                  step={1}
                  defaultValue={0}
                  onChange={(v) => patch({ contrast: v, enabled: true })}
                />
                <LumetriSliderRow
                  label="Highlights"
                  value={value.highlights}
                  min={-100}
                  max={100}
                  step={1}
                  defaultValue={0}
                  onChange={(v) => patch({ highlights: v, enabled: true })}
                />
                <LumetriSliderRow
                  label="Shadows"
                  value={value.shadows}
                  min={-100}
                  max={100}
                  step={1}
                  defaultValue={0}
                  onChange={(v) => patch({ shadows: v, enabled: true })}
                />
                <LumetriSliderRow
                  label="Whites"
                  value={value.whites}
                  min={-100}
                  max={100}
                  step={1}
                  defaultValue={0}
                  onChange={(v) => patch({ whites: v, enabled: true })}
                />
                <LumetriSliderRow
                  label="Blacks"
                  value={value.blacks}
                  min={-100}
                  max={100}
                  step={1}
                  defaultValue={0}
                  onChange={(v) => patch({ blacks: v, enabled: true })}
                />
              </div>
            )}
          </div>

          <p className="text-[10px] text-text-tertiary pt-1">
            Live GPU preview &amp; 1:1 FFmpeg export. Double-click any label or value to reset it.
          </p>
        </div>
      )}
    </section>
  );
};
