"use client";

import React, { useState, useRef } from "react";
import { formatTimestamp, parseTimestamp, formatClipDuration } from "@/lib/time";
import { cn } from "@/lib/utils";

interface ScrubbableTimeProps {
  value: number; // in seconds
  onChange: (val: number) => void;
  min?: number;
  max?: number;
  hours?: boolean;
  label?: string;
  className?: string;
  onLiveSeek?: (val: number) => void;
  showStepButtons?: boolean;
}

export function ScrubbableTime({
  value,
  onChange,
  min = 0,
  max = Infinity,
  hours = false,
  label,
  className,
  onLiveSeek,
  showStepButtons: _showStepButtons = false,
}: ScrubbableTimeProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [inputValue, setInputValue] = useState("");
  const [isScrubbing, setIsScrubbing] = useState(false);

  const startXRef = useRef(0);
  const startValRef = useRef(0);
  const hasDraggedRef = useRef(false);
  const currentValRef = useRef(value);
  currentValRef.current = value;

  const handlePointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    // Left-click only
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }

    startXRef.current = e.clientX;
    startValRef.current = currentValRef.current;
    hasDraggedRef.current = false;
    setIsScrubbing(true);

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - startXRef.current;
      if (Math.abs(deltaX) > 2) {
        hasDraggedRef.current = true;
      }

      // Sensitivity:
      // Shift = 0.5s per pixel (fast scrub)
      // Ctrl/Alt = 0.02s per pixel (fine scrub)
      // Default = 0.1s per pixel (smooth scrub)
      let scale = 0.1;
      if (moveEvent.shiftKey) scale = 0.5;
      else if (moveEvent.altKey || moveEvent.ctrlKey) scale = 0.02;

      let nextVal = startValRef.current + deltaX * scale;
      nextVal = Math.max(min, Math.min(max, nextVal));
      nextVal = Math.round(nextVal * 10) / 10;

      onChange(nextVal);
      if (onLiveSeek) {
        onLiveSeek(nextVal);
      }
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setIsScrubbing(false);

      // If user merely clicked without dragging, switch to text input mode
      if (!hasDraggedRef.current) {
        setInputValue(formatTimestamp(currentValRef.current, hours));
        setIsEditing(true);
      }
    };

    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const handleInputBlur = () => {
    setIsEditing(false);
    const parsed = parseTimestamp(inputValue);
    if (parsed !== null) {
      const clamped = Math.max(min, Math.min(max, Math.round(parsed * 10) / 10));
      onChange(clamped);
      if (onLiveSeek) onLiveSeek(clamped);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.currentTarget.blur();
    } else if (e.key === "Escape") {
      setIsEditing(false);
    }
  };

  if (isEditing) {
    return (
      <input
        type="text"
        autoFocus
        value={inputValue}
        onChange={(e) => setInputValue(e.target.value)}
        onBlur={handleInputBlur}
        onKeyDown={handleInputKeyDown}
        className={cn(
          "h-6 px-1.5 w-16 text-center font-mono text-[11px] bg-[#121212] text-white rounded border border-blue-500 focus:outline-none",
          className
        )}
      />
    );
  }

  return (
    <span
      onPointerDown={handlePointerDown}
      title="Slide left/right to scrub timestamp • Click to edit exact time"
      className={cn(
        "inline-flex items-center gap-1 font-mono text-[11px] px-1.5 py-0.5 rounded transition-all cursor-ew-resize select-none border border-transparent",
        isScrubbing
          ? "bg-blue-600 text-white shadow-xs font-semibold"
          : "hover:bg-surface-muted hover:border-border hover:text-foreground text-foreground/90",
        className
      )}
    >
      {label && <span className="text-[9px] text-muted-foreground uppercase font-sans">{label}</span>}
      <span className="tabular-nums underline decoration-dotted decoration-muted-foreground/50 underline-offset-2">
        {formatTimestamp(value, hours)}
      </span>
    </span>
  );
}

interface ScrubbableRangeProps {
  start: number;
  end: number;
  onChangeRange: (newStart: number, newEnd: number) => void;
  maxDuration: number;
  hours?: boolean;
  onLiveSeek?: (val: number) => void;
  className?: string;
}

/**
 * Premiere Pro style Slip Tool:
 * Dragging left/right slides the whole clip range forward or backward while preserving duration!
 */
export function ScrubbableRange({
  start,
  end,
  onChangeRange,
  maxDuration,
  hours: _hours = false,
  onLiveSeek,
  className,
}: ScrubbableRangeProps) {
  const [isScrubbing, setIsScrubbing] = useState(false);
  const startXRef = useRef(0);
  const startValRef = useRef(0);
  const endValRef = useRef(0);
  const currentStartRef = useRef(start);
  const currentEndRef = useRef(end);
  currentStartRef.current = start;
  currentEndRef.current = end;

  const handlePointerDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();

    startXRef.current = e.clientX;
    startValRef.current = currentStartRef.current;
    endValRef.current = currentEndRef.current;
    setIsScrubbing(true);

    const span = endValRef.current - startValRef.current;

    const onPointerMove = (moveEvent: PointerEvent) => {
      const deltaX = moveEvent.clientX - startXRef.current;
      let scale = 0.1;
      if (moveEvent.shiftKey) scale = 0.5;
      else if (moveEvent.altKey || moveEvent.ctrlKey) scale = 0.02;

      let newStart = startValRef.current + deltaX * scale;
      newStart = Math.max(0, Math.min(maxDuration - span, newStart));
      newStart = Math.round(newStart * 10) / 10;
      const newEnd = Math.round((newStart + span) * 10) / 10;

      onChangeRange(newStart, newEnd);
      if (onLiveSeek) {
        onLiveSeek(newStart);
      }
    };

    const onPointerUp = () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setIsScrubbing(false);
    };

    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  const durationSec = Math.max(0, Math.round((end - start) * 10) / 10);

  return (
    <span
      onPointerDown={handlePointerDown}
      title="Slide horizontally to shift the entire clip window forward or backward (Slip Tool)"
      className={cn(
        "inline-flex items-center gap-1 font-mono text-[10px] px-1.5 py-0.5 rounded cursor-ew-resize select-none border transition-all",
        isScrubbing
          ? "bg-accent/20 border-accent text-accent font-semibold"
          : "border-border/60 bg-surface-muted/40 hover:bg-surface-muted hover:border-border text-muted-foreground hover:text-foreground",
        className
      )}
    >
      <span className="text-[10px] opacity-70">⇄</span>
      <span>{formatClipDuration(durationSec, true)}</span>
    </span>
  );
}

