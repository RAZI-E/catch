"use client";

import { useCallback, useRef } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  TelemetryEventPayload,
  TelemetryEventType,
  telemetryDispatcher,
  getOrCreateSessionId,
  logQueryCandidates,
  CandidateClipInfo,
} from "@/lib/telemetry";
import { getApiUrl } from "@/lib/api";

interface UseTelemetryOptions {
  sessionId?: string;
  queryId?: string;
  videoId?: string;
}

export function useTelemetry(options: UseTelemetryOptions = {}) {
  const sessionId = options.sessionId || getOrCreateSessionId();
  const queryIdRef = useRef<string>(options.queryId || "");
  const videoIdRef = useRef<string>(options.videoId || "");

  // Update refs when props change
  if (options.queryId) queryIdRef.current = options.queryId;
  if (options.videoId) videoIdRef.current = options.videoId;

  // TanStack Query mutation for telemetry delivery
  const telemetryMutation = useMutation({
    mutationFn: async (event: TelemetryEventPayload) => {
      const url = getApiUrl("/api/telemetry");
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
      });
      if (!res.ok) throw new Error("Telemetry upload failed");
      return res.json();
    },
    onError: (err, variables) => {
      // Fallback to queue dispatcher if mutation experiences network glitch
      telemetryDispatcher.enqueue(variables);
    },
  });

  const trackEvent = useCallback(
    (
      eventType: TelemetryEventType,
      clipId: string,
      positionRank = 0,
      extra: Partial<TelemetryEventPayload> = {},
      urgent = false
    ) => {
      const payload: TelemetryEventPayload = {
        session_id: sessionId,
        query_id: queryIdRef.current || "default_query",
        clip_id: clipId,
        video_id: videoIdRef.current || extra.video_id || "unknown_video",
        event_type: eventType,
        position_rank: positionRank,
        client_timestamp: Date.now() / 1000,
        ...extra,
      };

      if (urgent) {
        // High-signal events trigger TanStack mutation + immediate flush
        telemetryMutation.mutate(payload);
      } else {
        // High-frequency telemetry (progress, dwell, impressions) enqueued non-blockingly
        telemetryDispatcher.enqueue(payload, false);
      }
    },
    [sessionId, telemetryMutation]
  );

  // ---------------------------------------------------------------------------
  // Explicit Feedback Tracking
  // ---------------------------------------------------------------------------
  const trackRating = useCallback(
    (clipId: string, positionRank: number, rating: 1 | -1, reason?: string) => {
      const eventType = rating === 1 ? "thumbs_up" : "thumbs_down";
      trackEvent(
        eventType,
        clipId,
        positionRank,
        {
          rating,
          metadata: { reason },
        },
        true // Urgent: immediate ranking update
      );
    },
    [trackEvent]
  );

  const trackThumbsUp = useCallback(
    (clipId: string, positionRank = 0, reason?: string) => {
      trackRating(clipId, positionRank, 1, reason);
    },
    [trackRating]
  );

  const trackThumbsDown = useCallback(
    (clipId: string, positionRank = 0, reason?: string) => {
      trackRating(clipId, positionRank, -1, reason);
    },
    [trackRating]
  );

  const trackSave = useCallback(
    (clipId: string, positionRank: number, isSaved: boolean) => {
      trackEvent(
        isSaved ? "save" : "unsave",
        clipId,
        positionRank,
        {
          metadata: { is_saved: isSaved },
        },
        true
      );
    },
    [trackEvent]
  );

  const trackUnsave = useCallback(
    (clipId: string, positionRank = 0) => {
      trackSave(clipId, positionRank, false);
    },
    [trackSave]
  );

  const trackTrim = useCallback(
    (
      clipId: string,
      positionRank: number,
      oldRange: { start: number; end: number },
      newRange: { start: number; end: number },
      metadata: Record<string, any> = {}
    ) => {
      const deltaDur = Math.round(((newRange.end - newRange.start) - (oldRange.end - oldRange.start)) * 100) / 100;
      trackEvent(
        "trim",
        clipId,
        positionRank,
        {
          metadata: {
            old_start: oldRange.start,
            old_end: oldRange.end,
            new_start: newRange.start,
            new_end: newRange.end,
            delta_duration: deltaDur,
            ...metadata,
          },
        },
        false
      );
    },
    [trackEvent]
  );

  // ---------------------------------------------------------------------------
  // Implicit Feedback Tracking
  // ---------------------------------------------------------------------------
  const trackImpression = useCallback(
    (clipId: string, positionRank: number, metadata: Record<string, any> = {}) => {
      trackEvent("impression", clipId, positionRank, { metadata }, false);
    },
    [trackEvent]
  );

  const trackDwell = useCallback(
    (clipId: string, positionRank: number, dwellTimeMs: number, metadata: Record<string, any> = {}) => {
      trackEvent(
        "dwell",
        clipId,
        positionRank,
        {
          dwell_time_ms: dwellTimeMs,
          metadata,
        },
        false
      );
    },
    [trackEvent]
  );

  const trackPlay = useCallback(
    (clipId: string, positionRank: number, playhead: number) => {
      trackEvent(
        "play",
        clipId,
        positionRank,
        {
          metadata: { playhead },
        },
        false
      );
    },
    [trackEvent]
  );

  const trackPause = useCallback(
    (
      clipId: string,
      positionRank: number,
      playhead: number,
      watchDuration: number,
      completionRate: number
    ) => {
      trackEvent(
        "pause",
        clipId,
        positionRank,
        {
          watch_time_seconds: Math.round(watchDuration * 10) / 10,
          completion_rate: Math.round(completionRate * 100) / 100,
          metadata: { playhead },
        },
        false
      );
    },
    [trackEvent]
  );

  const trackWatchProgress = useCallback(
    (
      clipId: string,
      positionRank: number,
      watchDuration: number,
      completionRate: number
    ) => {
      trackEvent(
        "watch_progress",
        clipId,
        positionRank,
        {
          watch_time_seconds: Math.round(watchDuration * 10) / 10,
          completion_rate: Math.round(completionRate * 100) / 100,
        },
        false
      );
    },
    [trackEvent]
  );

  const trackLoop = useCallback(
    (
      clipId: string,
      positionRank: number,
      loopCount: number,
      completionRate: number
    ) => {
      trackEvent(
        "loop",
        clipId,
        positionRank,
        {
          completion_rate: Math.round(completionRate * 100) / 100,
          metadata: { loop_count: loopCount },
        },
        true
      );
    },
    [trackEvent]
  );

  const trackDownload = useCallback(
    (
      clipId: string,
      positionRank: number,
      layout: string,
      kind: string,
      metadata: Record<string, any> = {}
    ) => {
      trackEvent(
        "download",
        clipId,
        positionRank,
        {
          metadata: { layout, kind, ...metadata },
        },
        true
      );
    },
    [trackEvent]
  );

  // ---------------------------------------------------------------------------
  // Query & Candidate List Logging
  // ---------------------------------------------------------------------------
  const recordCandidateList = useCallback(
    async (
      candidates: CandidateClipInfo[],
      searchQuery?: string,
      videoId?: string
    ) => {
      const qid = queryIdRef.current || "query_" + Date.now();
      const vid = videoId || videoIdRef.current;
      await logQueryCandidates({
        query_id: qid,
        session_id: sessionId,
        video_id: vid,
        search_query: searchQuery,
        candidates,
      });
    },
    [sessionId]
  );

  return {
    sessionId,
    queryId: queryIdRef.current,
    trackRating,
    trackThumbsUp,
    trackThumbsDown,
    trackSave,
    trackUnsave,
    trackTrim,
    trackImpression,
    trackDwell,
    trackPlay,
    trackPause,
    trackWatchProgress,
    trackLoop,
    trackDownload,
    recordCandidateList,
    isSubmitting: telemetryMutation.isPending,
  };
}

