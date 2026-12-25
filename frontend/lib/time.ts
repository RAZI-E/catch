export function parseYouTubeId(input: string): string | null {
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  const match = /(?:v=|\/|youtu\.be\/|embed\/|shorts\/)([a-zA-Z0-9_-]{11})/.exec(trimmed);
  return match ? match[1] : null;
}

export function formatTimestamp(sec: number, withHours = false): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (withHours || h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatPrecise(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const total = Math.floor(sec);
  const frac = Math.floor((sec - total) * 10);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}.${frac}`;
}

export function parseTimestamp(input: string): number | null {
  const raw = input.trim().toLowerCase();
  if (!raw) return null;

  // Support duration suffixes like "1h 20m 15s", "1m 30s", "90s", "45.5s"
  if (/[hms]/.test(raw)) {
    const hMatch = /(\d+(?:\.\d+)?)\s*h/.exec(raw);
    const mMatch = /(\d+(?:\.\d+)?)\s*m/.exec(raw);
    const sMatch = /(\d+(?:\.\d+)?)\s*s/.exec(raw);
    if (hMatch || mMatch || sMatch) {
      const h = hMatch ? parseFloat(hMatch[1]) : 0;
      const m = mMatch ? parseFloat(mMatch[1]) : 0;
      const s = sMatch ? parseFloat(sMatch[1]) : 0;
      const total = h * 3600 + m * 60 + s;
      return Number.isFinite(total) ? total : null;
    }
  }

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const val = parseFloat(raw);
    return Number.isFinite(val) ? val : null;
  }
  const parts = raw.split(":").map((p) => p.trim());
  if (parts.some((p) => !/^\d+(?:\.\d+)?$/.test(p))) return null;
  if (parts.length === 2) {
    const [m, s] = parts.map(Number);
    return m * 60 + s;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts.map(Number);
    return h * 3600 + m * 60 + s;
  }
  return null;
}

export function elapsedLabel(start?: number | null, end?: number | null, now?: number): string {
  if (!start) return "";
  const finish = end ?? now ?? Date.now();
  const ms = Math.max(0, finish - start);
  const sec = Math.floor(ms / 1000);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

export function formatRelativeTime(epochSec?: number): string {
  if (!epochSec) return "Recently";
  const now = Date.now();
  const timeMs = epochSec > 1e11 ? epochSec : epochSec * 1000;
  const diffSec = Math.floor(Math.max(0, now - timeMs) / 1000);

  if (diffSec < 60) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  if (diffSec < 604800) return `${Math.floor(diffSec / 86400)}d ago`;

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const d = new Date(timeMs);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

export function formatClipDuration(sec: number, withFraction = false): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0s";

  if (sec < 60) {
    if (withFraction) {
      const formatted = sec.toFixed(1);
      return formatted.endsWith(".0") ? `${Math.floor(sec)}s` : `${formatted}s`;
    }
    return `${Math.round(sec)}s`;
  }

  const totalSec = Math.round(sec);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;

  if (s === 0) return `${m}m`;
  return `${m}m ${s}s`;
}

