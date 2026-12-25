import { getApiUrl } from "./api";

export type TelemetryEventType =
  | "impression"
  | "dwell"
  | "play"
  | "pause"
  | "watch_progress"
  | "loop"
  | "download"
  | "thumbs_up"
  | "thumbs_down"
  | "save"
  | "unsave"
  | "trim";

export interface TelemetryEventPayload {
  event_id?: string;
  session_id: string;
  query_id: string;
  clip_id: string;
  video_id: string;
  event_type: TelemetryEventType;
  position_rank?: number;
  watch_time_seconds?: number;
  completion_rate?: number;
  dwell_time_ms?: number;
  rating?: number; // 1 or -1
  metadata?: Record<string, any>;
  client_timestamp?: number;
}

export interface CandidateClipInfo {
  clip_id: string;
  initial_rank: number;
  initial_score: number;
}

// ---------------------------------------------------------------------------
// Session & Query Management
// ---------------------------------------------------------------------------
const SESSION_STORAGE_KEY = "catch_telemetry_session_id";

export function getOrCreateSessionId(): string {
  if (typeof window === "undefined") return "server_session";
  try {
    let sid = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!sid) {
      sid = "sess_" + Math.random().toString(36).substring(2, 9) + "_" + Date.now();
      window.sessionStorage.setItem(SESSION_STORAGE_KEY, sid);
    }
    return sid;
  } catch {
    return "anon_session_" + Date.now();
  }
}

export function generateQueryId(): string {
  return "qry_" + Math.random().toString(36).substring(2, 9) + "_" + Date.now();
}

// ---------------------------------------------------------------------------
// In-Memory Telemetry Queue & Non-Blocking Flush Engine
// ---------------------------------------------------------------------------
class TelemetryDispatcher {
  private queue: TelemetryEventPayload[] = [];
  private flushTimer: any = null;
  private readonly FLUSH_INTERVAL_MS = 2500;
  private readonly MAX_BATCH_SIZE = 8;

  constructor() {
    if (typeof window !== "undefined") {
      // Flush before window unloads using sendBeacon
      window.addEventListener("pagehide", () => this.flushBeacon());
      window.addEventListener("beforeunload", () => this.flushBeacon());
    }
  }

  public enqueue(event: TelemetryEventPayload, urgent = false) {
    const enriched: TelemetryEventPayload = {
      client_timestamp: Date.now() / 1000,
      position_rank: event.position_rank ?? 0,
      ...event,
      session_id: event.session_id || getOrCreateSessionId(),
    };

    this.queue.push(enriched);

    if (urgent || this.queue.length >= this.MAX_BATCH_SIZE) {
      this.flush();
    } else if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), this.FLUSH_INTERVAL_MS);
    }
  }

  public async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    if (this.queue.length === 0) return;

    const batch = [...this.queue];
    this.queue = [];

    const url = getApiUrl("/api/telemetry");

    try {
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ events: batch }),
        keepalive: true,
      });
    } catch (err) {
      // Re-queue on failure if not exceeding bounds
      if (this.queue.length < 50) {
        this.queue.unshift(...batch);
      }
      console.debug("[Telemetry] Failed to deliver batch:", err);
    }
  }

  public flushBeacon(): void {
    if (this.queue.length === 0) return;
    const batch = [...this.queue];
    this.queue = [];

    const url = getApiUrl("/api/telemetry");
    const payload = JSON.stringify({ events: batch });

    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon(url, blob);
    } else {
      fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  }
}

export const telemetryDispatcher = new TelemetryDispatcher();

export async function logQueryCandidates(params: {
  query_id: string;
  session_id?: string;
  video_id: string;
  search_query?: string;
  candidates: CandidateClipInfo[];
}): Promise<void> {
  const url = getApiUrl("/api/telemetry/query");
  const payload = {
    query_id: params.query_id,
    session_id: params.session_id || getOrCreateSessionId(),
    video_id: params.video_id,
    search_query: params.search_query || "",
    candidates: params.candidates,
  };

  try {
    await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    });
  } catch (err) {
    console.debug("[Telemetry] Failed to log query candidates:", err);
  }
}

