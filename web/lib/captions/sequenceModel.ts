/**
 * Single-Source-of-Truth Non-Linear Editing (NLE) Sequence Timeline Model.
 * Pure, immutable state & deterministic compiler bridging:
 *   - Premiere Pro-style multi-track UI (V1 Video, A1 Audio, CAPTIONS, V2 B-Roll, A2 Music, A3 SFX)
 *   - 60fps <video> playback skipping deleted segments cleanly
 *   - Backward-compatible `edit_segments` + filtered `words[]` for FFmpeg / libass export
 */

import type { BrollPlacement, EditSegment, PanKeyframe, SfxCue, Word } from "../types.ts";
import { makeWordKey, type EdlSlice, type RawCaptionWord } from "./roles.ts";

export type SequenceTrackId = "CAPTIONS" | "V2_BROLL" | "V1" | "A1" | "A2_MUSIC" | "A3_SFX";
export type TimelineTool = "select" | "razor" | "ripple" | "hand";
export type CaptionTrackMode = "word" | "line";

export interface TrackHeaderState {
  id: SequenceTrackId;
  label: string;
  locked: boolean;
  targeted: boolean;
  syncLocked: boolean;
  visible: boolean;
  muted: boolean;
  solo: boolean;
}

export interface SequenceSegment {
  id: string;
  track: SequenceTrackId;
  link_group_id?: string;
  source_start: number;
  source_end: number;
  seq_start: number;
  seq_end: number;
  role?: "hook" | "body";
  deleted?: boolean;
}

export interface CaptionWordAtom {
  word_id: number;
  word: string;
  key: string;
  source_start: number;
  source_end: number;
  seq_start: number;
  seq_end: number;
}

export interface CaptionClip {
  id: string;
  word_ids: number[];
  words: CaptionWordAtom[];
  text: string;
  source_start: number;
  source_end: number;
  seq_start: number;
  seq_end: number;
  track: "CAPTIONS";
  deleted?: boolean;
}

export interface SequenceState {
  segments: SequenceSegment[];
  captions: CaptionClip[];
  deletedWordIds: number[];
  captionMode: CaptionTrackMode;
  linkedSelection: boolean;
  tracks: Record<SequenceTrackId, TrackHeaderState>;
  sourceDuration: number;
}

export interface CompiledSequenceEDL {
  editSegments: EditSegment[];
  slices: EdlSlice[];
  totalDuration: number;
  activeWords: RawCaptionWord[];
  activeSourceWords: Word[];
  deletedWordIdSet: Set<number>;
  sourceToSeq: (sourceSec: number) => number;
  seqToSource: (seqSec: number) => { sourceSec: number; sliceIdx: number };
}

export interface RippleShiftResult {
  cutSeqStart: number;
  cutSeqEnd: number;
  removedDur: number;
}

export const MIN_NLE_PX_PER_SEC = 15;
export const MAX_NLE_PX_PER_SEC = 1200;
const MIN_SEG_DUR = 0.08;

let _idCounter = 1;
function nextId(prefix: string): string {
  _idCounter += 1;
  return `${prefix}_${_idCounter}_${Math.random().toString(36).slice(2, 6)}`;
}

function r3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

export function createDefaultTracks(): Record<SequenceTrackId, TrackHeaderState> {
  return {
    CAPTIONS: {
      id: "CAPTIONS",
      label: "C1",
      locked: false,
      targeted: true,
      syncLocked: true,
      visible: true,
      muted: false,
      solo: false,
    },
    V2_BROLL: {
      id: "V2_BROLL",
      label: "V2",
      locked: false,
      targeted: false,
      syncLocked: true,
      visible: true,
      muted: false,
      solo: false,
    },
    V1: {
      id: "V1",
      label: "V1",
      locked: false,
      targeted: true,
      syncLocked: true,
      visible: true,
      muted: false,
      solo: false,
    },
    A1: {
      id: "A1",
      label: "A1",
      locked: false,
      targeted: true,
      syncLocked: true,
      visible: true,
      muted: false,
      solo: false,
    },
    A2_MUSIC: {
      id: "A2_MUSIC",
      label: "A2",
      locked: false,
      targeted: false,
      syncLocked: false,
      visible: true,
      muted: false,
      solo: false,
    },
    A3_SFX: {
      id: "A3_SFX",
      label: "A3",
      locked: false,
      targeted: false,
      syncLocked: true,
      visible: true,
      muted: false,
      solo: false,
    },
  };
}

/**
 * Re-packs active V1 & A1 segments sequentially after ripple edits, keeping
 * linked pairs aligned and returning active V1 slices for caption projection.
 */
function buildActiveV1Map(segments: SequenceSegment[]): SequenceSegment[] {
  return segments
    .filter((s) => s.track === "V1" && !s.deleted && s.source_end > s.source_start + 0.02)
    .sort((a, b) => a.seq_start - b.seq_start);
}

/**
 * Groups CaptionWordAtoms into LINE or WORD CaptionClips.
 */
export function groupAtomsIntoCaptionClips(
  atoms: CaptionWordAtom[],
  mode: CaptionTrackMode,
  deletedWordIdSet: Set<number>,
  existingDeletedClipIds?: Set<string>
): CaptionClip[] {
  const activeAtoms = atoms
    .filter((a) => !deletedWordIdSet.has(a.word_id))
    .sort((a, b) => a.seq_start - b.seq_start);

  if (activeAtoms.length === 0) return [];

  if (mode === "word") {
    return activeAtoms.map((a) => {
      const id = `cap_w_${a.word_id}`;
      return {
        id,
        word_ids: [a.word_id],
        words: [a],
        text: a.word,
        source_start: a.source_start,
        source_end: a.source_end,
        seq_start: a.seq_start,
        seq_end: a.seq_end,
        track: "CAPTIONS" as const,
        deleted: existingDeletedClipIds?.has(id) || false,
      };
    });
  }

  // LINE mode: group into punchy 3-5 word / <= 2.4s / <= 0.45s gap phrases
  const clips: CaptionClip[] = [];
  let bucket: CaptionWordAtom[] = [];

  const flush = () => {
    if (bucket.length === 0) return;
    const first = bucket[0];
    const last = bucket[bucket.length - 1];
    const id = `cap_l_${first.word_id}_${last.word_id}`;
    clips.push({
      id,
      word_ids: bucket.map((b) => b.word_id),
      words: bucket,
      text: bucket.map((b) => b.word).join(" "),
      source_start: first.source_start,
      source_end: last.source_end,
      seq_start: first.seq_start,
      seq_end: last.seq_end,
      track: "CAPTIONS",
      deleted: existingDeletedClipIds?.has(id) || false,
    });
    bucket = [];
  };

  for (const atom of activeAtoms) {
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1];
      const gap = atom.seq_start - prev.seq_end;
      const span = atom.seq_end - bucket[0].seq_start;
      const endsSentence = /[.?!]["']?$/.test(prev.word.trim());
      if (bucket.length >= 4 || gap > 0.45 || span > 2.4 || endsSentence) {
        flush();
      }
    }
    bucket.push(atom);
  }
  flush();

  return clips;
}

/**
 * Initializes a fresh NLE SequenceState from clip bounds, optional edit_segments,
 * and canonical source words.
 */
export function initSequenceState(params: {
  clipStart: number;
  clipEnd: number;
  editSegments?: EditSegment[] | null;
  sourceWords: Array<{ id?: number; word: string; start: number; end: number; sourceStart?: number; key?: string }>;
  sourceDuration?: number;
  captionMode?: CaptionTrackMode;
  linkedSelection?: boolean;
}): SequenceState {
  const {
    clipStart,
    clipEnd,
    editSegments,
    sourceWords,
    sourceDuration = Math.max(clipEnd, 1),
    captionMode = "word",
    linkedSelection = true,
  } = params;

  const rawRanges: Array<{ start: number; end: number; role: "hook" | "body" }> =
    editSegments && editSegments.length > 0
      ? editSegments
          .filter((s) => s.end > s.start + 0.05)
          .map((s) => ({
            start: r3(s.start),
            end: r3(s.end),
            role: s.role === "hook" ? "hook" : "body",
          }))
      : [{ start: r3(clipStart), end: r3(Math.max(clipStart + 0.2, clipEnd)), role: "body" }];

  const segments: SequenceSegment[] = [];
  let seqCursor = 0;

  for (let i = 0; i < rawRanges.length; i++) {
    const r = rawRanges[i];
    const dur = Math.max(MIN_SEG_DUR, r.end - r.start);
    const linkId = `lnk_${i}_${Math.round(r.start * 100)}`;
    const seqStart = r3(seqCursor);
    const seqEnd = r3(seqCursor + dur);

    segments.push({
      id: `v1_${i}_${Math.round(r.start * 100)}`,
      track: "V1",
      link_group_id: linkId,
      source_start: r.start,
      source_end: r.end,
      seq_start: seqStart,
      seq_end: seqEnd,
      role: r.role,
    });

    segments.push({
      id: `a1_${i}_${Math.round(r.start * 100)}`,
      track: "A1",
      link_group_id: linkId,
      source_start: r.start,
      source_end: r.end,
      seq_start: seqStart,
      seq_end: seqEnd,
      role: r.role,
    });

    seqCursor = seqEnd;
  }

  // Project source words onto active V1 segments
  const activeV1 = buildActiveV1Map(segments);
  const atoms: CaptionWordAtom[] = [];
  let autoWordId = 1;

  for (const w of sourceWords) {
    const txt = String(w.word || "").trim();
    if (!txt) continue;
    const srcS = Number(w.sourceStart ?? w.start);
    const srcE = Math.max(srcS + 0.04, Number(w.end ?? srcS + 0.15));
    const mid = (srcS + srcE) * 0.5;
    const wid = typeof w.id === "number" && Number.isFinite(w.id) ? w.id : autoWordId++;
    if (wid >= autoWordId) autoWordId = wid + 1;

    for (const seg of activeV1) {
      if (mid >= seg.source_start - 0.02 && mid <= seg.source_end + 0.02) {
        const clampedS = Math.max(seg.source_start, srcS);
        const clampedE = Math.min(seg.source_end, Math.max(clampedS + 0.04, srcE));
        const seqS = r3(seg.seq_start + (clampedS - seg.source_start));
        const seqE = r3(Math.max(seqS + 0.04, seg.seq_start + (clampedE - seg.source_start)));
        atoms.push({
          word_id: wid,
          word: txt,
          key: w.key || makeWordKey(txt, clampedS),
          source_start: r3(clampedS),
          source_end: r3(clampedE),
          seq_start: seqS,
          seq_end: seqE,
        });
        break;
      }
    }
  }

  const captions = groupAtomsIntoCaptionClips(atoms, captionMode, new Set());

  return {
    segments,
    captions,
    deletedWordIds: [],
    captionMode,
    linkedSelection,
    tracks: createDefaultTracks(),
    sourceDuration: Math.max(sourceDuration, clipEnd, 1),
  };
}

/**
 * Switches caption track grouping between WORD and LINE mode without losing deletions or edits.
 */
export function setSequenceCaptionMode(state: SequenceState, mode: CaptionTrackMode): SequenceState {
  if (state.captionMode === mode) return state;
  const allAtoms: CaptionWordAtom[] = [];
  for (const c of state.captions) {
    if (c.deleted) continue;
    for (const a of c.words) {
      allAtoms.push(a);
    }
  }
  const delSet = new Set(state.deletedWordIds);
  const nextCaptions = groupAtomsIntoCaptionClips(allAtoms, mode, delSet);
  return {
    ...state,
    captionMode: mode,
    captions: nextCaptions,
  };
}

/**
 * Splits a single SequenceSegment at `seqTime`.
 */
function splitSegmentAt(
  seg: SequenceSegment,
  seqTime: number,
  leftLinkId?: string,
  rightLinkId?: string
): [SequenceSegment, SequenceSegment] | null {
  if (seg.deleted) return null;
  if (seqTime <= seg.seq_start + MIN_SEG_DUR || seqTime >= seg.seq_end - MIN_SEG_DUR) {
    return null;
  }
  const offset = seqTime - seg.seq_start;
  const splitSource = r3(seg.source_start + offset);
  const splitSeq = r3(seqTime);

  const left: SequenceSegment = {
    ...seg,
    id: nextId(seg.track.toLowerCase()),
    link_group_id: leftLinkId ?? seg.link_group_id,
    source_end: splitSource,
    seq_end: splitSeq,
  };
  const right: SequenceSegment = {
    ...seg,
    id: nextId(seg.track.toLowerCase()),
    link_group_id: rightLinkId ?? seg.link_group_id,
    source_start: splitSource,
    seq_start: splitSeq,
  };
  return [left, right];
}

/**
 * Splits a CaptionClip at `seqTime`. For multi-word LINE clips, cleanly partitions
 * words at the nearest word boundary without dropping any words.
 */
function splitCaptionClipAt(clip: CaptionClip, seqTime: number): [CaptionClip, CaptionClip] | null {
  if (clip.deleted) return null;
  if (seqTime <= clip.seq_start + 0.03 || seqTime >= clip.seq_end - 0.03) return null;

  if (clip.words.length <= 1) {
    // Single-word clip: split timing cleanly into two halves only if wide enough
    if (clip.seq_end - clip.seq_start < 0.16) return null;
    const atom = clip.words[0];
    const splitSeq = r3(seqTime);
    const splitSrc = r3(clip.source_start + (seqTime - clip.seq_start));
    const leftAtom: CaptionWordAtom = {
      ...atom,
      seq_end: splitSeq,
      source_end: splitSrc,
    };
    const rightAtom: CaptionWordAtom = {
      ...atom,
      word_id: atom.word_id + 1000000,
      seq_start: splitSeq,
      source_start: splitSrc,
    };
    return [
      {
        ...clip,
        id: nextId("cap"),
        words: [leftAtom],
        word_ids: [leftAtom.word_id],
        seq_end: splitSeq,
        source_end: splitSrc,
      },
      {
        ...clip,
        id: nextId("cap"),
        words: [rightAtom],
        word_ids: [rightAtom.word_id],
        seq_start: splitSeq,
        source_start: splitSrc,
      },
    ];
  }

  // Multi-word LINE clip: find partition index where word midpoints cross seqTime
  let splitIdx = clip.words.findIndex((w) => (w.seq_start + w.seq_end) * 0.5 >= seqTime);
  if (splitIdx <= 0) splitIdx = 1;
  if (splitIdx >= clip.words.length) splitIdx = clip.words.length - 1;

  const leftWords = clip.words.slice(0, splitIdx);
  const rightWords = clip.words.slice(splitIdx);
  if (leftWords.length === 0 || rightWords.length === 0) return null;

  const leftClip: CaptionClip = {
    id: nextId("cap"),
    word_ids: leftWords.map((w) => w.word_id),
    words: leftWords,
    text: leftWords.map((w) => w.word).join(" "),
    source_start: leftWords[0].source_start,
    source_end: leftWords[leftWords.length - 1].source_end,
    seq_start: leftWords[0].seq_start,
    seq_end: leftWords[leftWords.length - 1].seq_end,
    track: "CAPTIONS",
  };

  const rightClip: CaptionClip = {
    id: nextId("cap"),
    word_ids: rightWords.map((w) => w.word_id),
    words: rightWords,
    text: rightWords.map((w) => w.word).join(" "),
    source_start: rightWords[0].source_start,
    source_end: rightWords[rightWords.length - 1].source_end,
    seq_start: rightWords[0].seq_start,
    seq_end: rightWords[rightWords.length - 1].seq_end,
    track: "CAPTIONS",
  };

  return [leftClip, rightClip];
}

/**
 * Premiere Pro Razor / Add Edit (C click or Ctrl+K at playhead):
 * - When `targetTrack` is `"ALL_TARGETED"` (Ctrl+K), splits all unlocked targeted tracks.
 * - When `targetTrack` is V1/A1 and `linkedSelection` is ON (and `!altBypassLink`),
 *   splits V1 + A1 + overlapping CAPTIONS clips at the exact same timestamp.
 * - Locked tracks are strictly skipped.
 */
export function razorSplitAtTime(
  state: SequenceState,
  seqTime: number,
  options?: {
    targetTrack?: SequenceTrackId | "ALL_TARGETED";
    linkedSelection?: boolean;
    altBypassLink?: boolean;
  }
): SequenceState {
  const targetTrack = options?.targetTrack ?? "ALL_TARGETED";
  const linked = options?.altBypassLink ? false : (options?.linkedSelection ?? state.linkedSelection);

  const shouldSplitV1 =
    !state.tracks.V1.locked &&
    (targetTrack === "ALL_TARGETED"
      ? state.tracks.V1.targeted
      : targetTrack === "V1" || (linked && targetTrack === "A1"));

  const shouldSplitA1 =
    !state.tracks.A1.locked &&
    (targetTrack === "ALL_TARGETED"
      ? state.tracks.A1.targeted
      : targetTrack === "A1" || (linked && targetTrack === "V1"));

  const shouldSplitCaptions =
    !state.tracks.CAPTIONS.locked &&
    (targetTrack === "ALL_TARGETED"
      ? state.tracks.CAPTIONS.targeted
      : targetTrack === "CAPTIONS" || (linked && (targetTrack === "V1" || targetTrack === "A1")));

  // Pre-generate linked pair IDs for any link_group_id being split on both V1 & A1
  const splitLinkMap = new Map<string, [string, string]>();
  let changed = false;

  const nextSegments: SequenceSegment[] = [];
  for (const seg of state.segments) {
    const canSplit =
      (seg.track === "V1" && shouldSplitV1) ||
      (seg.track === "A1" && shouldSplitA1);

    if (canSplit && !seg.deleted && seqTime > seg.seq_start + MIN_SEG_DUR && seqTime < seg.seq_end - MIN_SEG_DUR) {
      let pairIds: [string, string] | undefined;
      if (seg.link_group_id && shouldSplitV1 && shouldSplitA1) {
        pairIds = splitLinkMap.get(seg.link_group_id);
        if (!pairIds) {
          pairIds = [nextId("lnk"), nextId("lnk")];
          splitLinkMap.set(seg.link_group_id, pairIds);
        }
      }
      const res = splitSegmentAt(seg, seqTime, pairIds?.[0], pairIds?.[1]);
      if (res) {
        nextSegments.push(res[0], res[1]);
        changed = true;
        continue;
      }
    }
    nextSegments.push(seg);
  }

  const nextCaptions: CaptionClip[] = [];
  for (const cap of state.captions) {
    if (shouldSplitCaptions && !cap.deleted && seqTime > cap.seq_start + 0.03 && seqTime < cap.seq_end - 0.03) {
      const res = splitCaptionClipAt(cap, seqTime);
      if (res) {
        nextCaptions.push(res[0], res[1]);
        changed = true;
        continue;
      }
    }
    nextCaptions.push(cap);
  }

  if (!changed) return state;
  return {
    ...state,
    segments: nextSegments,
    captions: nextCaptions,
  };
}

/**
 * Deletes selected segments and/or caption clips.
 * - Linked Selection ON + V1/A1 selected: deletes V1 + linked A1 + all CaptionClips/words overlapping that range!
 * - Mode `"ripple"`: closes gaps and shifts all downstream segments & captions flush left.
 * - Mode `"lift"`: removes media/captions while leaving timeline gap (downstream stays in place).
 * - Caption-only selection: deletes ONLY the caption clip(s), preserving V1/A1 video untouched!
 */
export function deleteSelection(
  state: SequenceState,
  selectedIds: string[],
  options?: {
    mode?: "ripple" | "lift";
    linkedSelection?: boolean;
    deleteCaptionsOnly?: boolean;
    deleteVideoOnly?: boolean;
  }
): { state: SequenceState; rippleShifts: RippleShiftResult[] } {
  if (selectedIds.length === 0) return { state, rippleShifts: [] };

  const mode = options?.mode ?? "ripple";
  const linked = options?.linkedSelection ?? state.linkedSelection;
  const selSet = new Set(selectedIds);

  const segIdsToDelete = new Set<string>();
  const capIdsToDelete = new Set<string>();
  const deletedRanges: Array<{ start: number; end: number }> = [];

  // 1. Collect directly selected segments (respecting track locks)
  if (!options?.deleteCaptionsOnly) {
    for (const seg of state.segments) {
      if (seg.deleted || !selSet.has(seg.id)) continue;
      if (state.tracks[seg.track]?.locked) continue;
      segIdsToDelete.add(seg.id);
      if (seg.track === "V1" || seg.track === "A1") {
        deletedRanges.push({ start: seg.seq_start, end: seg.seq_end });
      }
      // Include linked V1<->A1 sibling when linked selection is ON
      if (linked && seg.link_group_id) {
        for (const peer of state.segments) {
          if (!peer.deleted && peer.link_group_id === seg.link_group_id && !state.tracks[peer.track]?.locked) {
            segIdsToDelete.add(peer.id);
          }
        }
      }
    }
  }

  // 2. Collect directly selected captions (respecting CAPTIONS lock)
  if (!options?.deleteVideoOnly && !state.tracks.CAPTIONS.locked) {
    for (const cap of state.captions) {
      if (!cap.deleted && selSet.has(cap.id)) {
        capIdsToDelete.add(cap.id);
      }
    }
  }

  // 3. When Linked Selection is ON and V1/A1 range was deleted, also delete overlapping captions above it!
  const newDeletedWordIds = new Set<number>(state.deletedWordIds);
  if (linked && !options?.deleteVideoOnly && deletedRanges.length > 0 && !state.tracks.CAPTIONS.locked) {
    for (const cap of state.captions) {
      if (cap.deleted) continue;
      const mid = (cap.seq_start + cap.seq_end) * 0.5;
      const overlapsRange = deletedRanges.some((r) => mid >= r.start - 0.02 && mid <= r.end + 0.02);
      if (overlapsRange) {
        capIdsToDelete.add(cap.id);
      }
    }
  }

  if (segIdsToDelete.size === 0 && capIdsToDelete.size === 0) {
    return { state, rippleShifts: [] };
  }

  // Mark deleted segments & caption clips + record deleted word IDs
  let nextSegments = state.segments.map((s) =>
    segIdsToDelete.has(s.id) ? { ...s, deleted: true } : s
  );

  let nextCaptions = state.captions.map((c) => {
    if (capIdsToDelete.has(c.id)) {
      for (const wid of c.word_ids) newDeletedWordIds.add(wid);
      return { ...c, deleted: true };
    }
    return c;
  });

  // Also strip individual words inside a partially overlapping multi-word LINE clip if a V1 range was deleted
  if (linked && !options?.deleteVideoOnly && deletedRanges.length > 0 && !state.tracks.CAPTIONS.locked) {
    nextCaptions = nextCaptions.map((c) => {
      if (c.deleted) return c;
      const keptWords = c.words.filter((w) => {
        const wMid = (w.seq_start + w.seq_end) * 0.5;
        const hit = deletedRanges.some((r) => wMid >= r.start - 0.02 && wMid <= r.end + 0.02);
        if (hit) newDeletedWordIds.add(w.word_id);
        return !hit;
      });
      if (keptWords.length === c.words.length) return c;
      if (keptWords.length === 0) return { ...c, deleted: true };
      return {
        ...c,
        words: keptWords,
        word_ids: keptWords.map((w) => w.word_id),
        text: keptWords.map((w) => w.word).join(" "),
        source_start: keptWords[0].source_start,
        source_end: keptWords[keptWords.length - 1].source_end,
        seq_start: keptWords[0].seq_start,
        seq_end: keptWords[keptWords.length - 1].seq_end,
      };
    });
  }

  const rippleShifts: RippleShiftResult[] = [];

  // 4. Ripple close gaps if mode === "ripple" and at least one V1/A1 segment was removed
  if (mode === "ripple" && deletedRanges.length > 0) {
    // Merge & sort deleted ranges descending so we can shift cleanly
    const sorted = [...deletedRanges].sort((a, b) => a.start - b.start);
    const merged: Array<{ start: number; end: number }> = [];
    for (const r of sorted) {
      const last = merged[merged.length - 1];
      if (last && r.start <= last.end + 0.02) {
        last.end = Math.max(last.end, r.end);
      } else {
        merged.push({ ...r });
      }
    }

    // Apply each gap close in reverse chronological order
    for (let i = merged.length - 1; i >= 0; i--) {
      const gap = merged[i];
      const removedDur = r3(gap.end - gap.start);
      if (removedDur <= 0.005) continue;

      rippleShifts.unshift({
        cutSeqStart: gap.start,
        cutSeqEnd: gap.end,
        removedDur,
      });

      nextSegments = nextSegments.map((s) => {
        if (s.deleted) return s;
        if (s.seq_start >= gap.end - 0.02) {
          return {
            ...s,
            seq_start: r3(Math.max(0, s.seq_start - removedDur)),
            seq_end: r3(Math.max(MIN_SEG_DUR, s.seq_end - removedDur)),
          };
        }
        return s;
      });

      if (state.tracks.CAPTIONS.syncLocked) {
        nextCaptions = nextCaptions.map((c) => {
          if (c.deleted) return c;
          if (c.seq_start >= gap.end - 0.02) {
            return {
              ...c,
              seq_start: r3(Math.max(0, c.seq_start - removedDur)),
              seq_end: r3(Math.max(0.04, c.seq_end - removedDur)),
              words: c.words.map((w) => ({
                ...w,
                seq_start: r3(Math.max(0, w.seq_start - removedDur)),
                seq_end: r3(Math.max(0.04, w.seq_end - removedDur)),
              })),
            };
          }
          return c;
        });
      }
    }
  }

  return {
    state: {
      ...state,
      segments: nextSegments,
      captions: nextCaptions,
      deletedWordIds: Array.from(newDeletedWordIds),
    },
    rippleShifts,
  };
}

/**
 * Ripple-trims the left or right edge of a V1/A1 segment, closing/opening space
 * and keeping linked A1 + downstream clips flush.
 */
export function rippleTrimSegmentEdge(
  state: SequenceState,
  segId: string,
  edge: "left" | "right",
  newSeqTime: number,
  options?: { linkedSelection?: boolean }
): { state: SequenceState; rippleShift: RippleShiftResult | null } {
  const seg = state.segments.find((s) => s.id === segId && !s.deleted);
  if (!seg || state.tracks[seg.track]?.locked) return { state, rippleShift: null };

  const linked = options?.linkedSelection ?? state.linkedSelection;
  const maxSource = state.sourceDuration;

  let deltaStart = 0;
  let deltaEnd = 0;

  if (edge === "left") {
    const rawDelta = newSeqTime - seg.seq_start;
    const minDelta = -seg.source_start; // cannot go before source 0
    const maxDelta = seg.seq_end - seg.seq_start - MIN_SEG_DUR;
    deltaStart = r3(Math.max(minDelta, Math.min(maxDelta, rawDelta)));
    if (Math.abs(deltaStart) < 0.01) return { state, rippleShift: null };
  } else {
    const rawDelta = newSeqTime - seg.seq_end;
    const minDelta = -(seg.seq_end - seg.seq_start - MIN_SEG_DUR);
    const maxDelta = Math.max(0, maxSource - seg.source_end);
    deltaEnd = r3(Math.max(minDelta, Math.min(maxDelta, rawDelta)));
    if (Math.abs(deltaEnd) < 0.01) return { state, rippleShift: null };
  }

  const targetIds = new Set<string>([seg.id]);
  if (linked && seg.link_group_id) {
    for (const p of state.segments) {
      if (!p.deleted && p.link_group_id === seg.link_group_id && !state.tracks[p.track]?.locked) {
        targetIds.add(p.id);
      }
    }
  }

  const durationDelta = edge === "left" ? -deltaStart : deltaEnd; // positive = grew, negative = shrank
  const oldEnd = seg.seq_end;

  const nextSegments = state.segments.map((s) => {
    if (s.deleted) return s;
    if (targetIds.has(s.id)) {
      if (edge === "left") {
        const nextSrcStart = r3(s.source_start + deltaStart);
        const nextDur = r3(s.source_end - nextSrcStart);
        return {
          ...s,
          source_start: nextSrcStart,
          seq_end: r3(s.seq_start + nextDur),
        };
      }
      const nextSrcEnd = r3(s.source_end + deltaEnd);
      const nextDur = r3(nextSrcEnd - s.source_start);
      return {
        ...s,
        source_end: nextSrcEnd,
        seq_end: r3(s.seq_start + nextDur),
      };
    }
    if (s.seq_start >= oldEnd - 0.02) {
      return {
        ...s,
        seq_start: r3(Math.max(0, s.seq_start + durationDelta)),
        seq_end: r3(Math.max(MIN_SEG_DUR, s.seq_end + durationDelta)),
      };
    }
    return s;
  });

  // Shift captions & drop words trimmed off the edge
  const updatedSeg = nextSegments.find((s) => s.id === seg.id)!;
  const newDeletedWordIds = new Set<number>(state.deletedWordIds);

  const nextCaptions = state.captions.map((c) => {
    if (c.deleted) return c;
    if (c.seq_start >= oldEnd - 0.02 && state.tracks.CAPTIONS.syncLocked) {
      return {
        ...c,
        seq_start: r3(Math.max(0, c.seq_start + durationDelta)),
        seq_end: r3(Math.max(0.04, c.seq_end + durationDelta)),
        words: c.words.map((w) => ({
          ...w,
          seq_start: r3(Math.max(0, w.seq_start + durationDelta)),
          seq_end: r3(Math.max(0.04, w.seq_end + durationDelta)),
        })),
      };
    }
    // Captions inside the trimmed segment: shift left if left edge moved inward, drop clipped words
    if (c.seq_end > seg.seq_start && c.seq_start < oldEnd) {
      const keptWords = c.words
        .filter((w) => {
          const mid = (w.source_start + w.source_end) * 0.5;
          const inside = mid >= updatedSeg.source_start - 0.02 && mid <= updatedSeg.source_end + 0.02;
          if (!inside) newDeletedWordIds.add(w.word_id);
          return inside;
        })
        .map((w) => ({
          ...w,
          seq_start: r3(updatedSeg.seq_start + (w.source_start - updatedSeg.source_start)),
          seq_end: r3(updatedSeg.seq_start + (w.source_end - updatedSeg.source_start)),
        }));
      if (keptWords.length === 0) return { ...c, deleted: true };
      return {
        ...c,
        words: keptWords,
        word_ids: keptWords.map((w) => w.word_id),
        text: keptWords.map((w) => w.word).join(" "),
        seq_start: keptWords[0].seq_start,
        seq_end: keptWords[keptWords.length - 1].seq_end,
      };
    }
    return c;
  });

  const rippleShift: RippleShiftResult | null =
    durationDelta < -0.01
      ? {
          cutSeqStart: edge === "left" ? seg.seq_start : updatedSeg.seq_end,
          cutSeqEnd: edge === "left" ? seg.seq_start - durationDelta : oldEnd,
          removedDur: r3(-durationDelta),
        }
      : null;

  return {
    state: {
      ...state,
      segments: nextSegments,
      captions: nextCaptions,
      deletedWordIds: Array.from(newDeletedWordIds),
    },
    rippleShift,
  };
}

/**
 * Restores specific deleted words (e.g. clicked "Restore" in left Captions panel or context menu).
 */
export function restoreWordsInSequence(state: SequenceState, wordIds: number[]): SequenceState {
  if (wordIds.length === 0) return state;
  const restoreSet = new Set(wordIds);
  const nextDeletedIds = state.deletedWordIds.filter((id) => !restoreSet.has(id));
  const nextCaptions = state.captions.map((c) => {
    if (c.deleted && c.word_ids.some((id) => restoreSet.has(id))) {
      return { ...c, deleted: false };
    }
    return c;
  });
  return {
    ...state,
    deletedWordIds: nextDeletedIds,
    captions: nextCaptions,
  };
}

/**
 * Deletes specific words by word_id (mirrored from left Captions card editor).
 */
export function deleteWordsInSequence(state: SequenceState, wordIds: number[]): SequenceState {
  if (wordIds.length === 0) return state;
  const delSet = new Set(wordIds);
  const nextDeletedIds = Array.from(new Set([...state.deletedWordIds, ...wordIds]));
  const nextCaptions = state.captions.map((c) => {
    if (c.deleted) return c;
    const remaining = c.words.filter((w) => !delSet.has(w.word_id));
    if (remaining.length === c.words.length) return c;
    if (remaining.length === 0) return { ...c, deleted: true };
    return {
      ...c,
      words: remaining,
      word_ids: remaining.map((w) => w.word_id),
      text: remaining.map((w) => w.word).join(" "),
      source_start: remaining[0].source_start,
      source_end: remaining[remaining.length - 1].source_end,
      seq_start: remaining[0].seq_start,
      seq_end: remaining[remaining.length - 1].seq_end,
    };
  });
  return {
    ...state,
    deletedWordIds: nextDeletedIds,
    captions: nextCaptions,
  };
}

/**
 * Inline edits the text of a CaptionClip (double-click on timeline).
 */
export function editCaptionClipText(state: SequenceState, clipId: string, newText: string): SequenceState {
  const clean = newText.trim();
  if (!clean) return state;
  const tokens = clean.split(/\s+/).filter(Boolean);
  return {
    ...state,
    captions: state.captions.map((c) => {
      if (c.id !== clipId) return c;
      const spanSeq = Math.max(0.08, c.seq_end - c.seq_start);
      const spanSrc = Math.max(0.08, c.source_end - c.source_start);
      const nextWords: CaptionWordAtom[] = tokens.map((tok, i) => {
        const existing = c.words[i];
        const frac0 = i / tokens.length;
        const frac1 = (i + 1) / tokens.length;
        const sSeq = existing && tokens.length === c.words.length ? existing.seq_start : r3(c.seq_start + spanSeq * frac0);
        const eSeq = existing && tokens.length === c.words.length ? existing.seq_end : r3(c.seq_start + spanSeq * frac1);
        const sSrc = existing && tokens.length === c.words.length ? existing.source_start : r3(c.source_start + spanSrc * frac0);
        const eSrc = existing && tokens.length === c.words.length ? existing.source_end : r3(c.source_start + spanSrc * frac1);
        return {
          word_id: existing ? existing.word_id : (c.word_ids[0] || 1) * 100 + i,
          word: tok,
          key: makeWordKey(tok, sSrc),
          source_start: sSrc,
          source_end: eSrc,
          seq_start: sSeq,
          seq_end: eSeq,
        };
      });
      return {
        ...c,
        text: clean,
        words: nextWords,
        word_ids: nextWords.map((w) => w.word_id),
      };
    }),
  };
}

/**
 * Unlinks or relinks a V1/A1 segment pair.
 */
export function toggleSegmentLink(state: SequenceState, segId: string): SequenceState {
  const seg = state.segments.find((s) => s.id === segId && !s.deleted);
  if (!seg) return state;
  if (seg.link_group_id) {
    const grp = seg.link_group_id;
    return {
      ...state,
      segments: state.segments.map((s) => (s.link_group_id === grp ? { ...s, link_group_id: undefined } : s)),
    };
  }
  const sibling = state.segments.find(
    (s) =>
      !s.deleted &&
      s.id !== seg.id &&
      Math.abs(s.seq_start - seg.seq_start) < 0.05 &&
      Math.abs(s.seq_end - seg.seq_end) < 0.05
  );
  if (!sibling) return state;
  const newLink = nextId("lnk");
  return {
    ...state,
    segments: state.segments.map((s) =>
      s.id === seg.id || s.id === sibling.id ? { ...s, link_group_id: newLink } : s
    ),
  };
}

/**
 * Deterministic Timeline Compiler:
 * Translates active SequenceState into backward-compatible `edit_segments`,
 * `EdlSlice[]`, sequence-shifted `activeWords[]`, filtered `activeSourceWords[]`,
 * and exact `sourceToSeq` / `seqToSource` coordinate transforms.
 */
export function compileSequenceEDL(state: SequenceState): CompiledSequenceEDL {
  const activeV1 = buildActiveV1Map(state.segments);
  const slices: EdlSlice[] = [];
  const editSegments: EditSegment[] = [];

  let totalDur = 0;
  for (const seg of activeV1) {
    const dur = Math.max(0.05, seg.source_end - seg.source_start);
    const dstOffset = r3(seg.seq_start);
    slices.push({
      srcStart: seg.source_start,
      srcEnd: seg.source_end,
      dstOffset,
      duration: r3(dur),
      role: seg.role === "hook" ? "hook" : "body",
    });
    editSegments.push({
      start: seg.source_start,
      end: seg.source_end,
      role: seg.role === "hook" ? "hook" : "body",
    });
    totalDur = Math.max(totalDur, r3(seg.seq_end));
  }

  const deletedWordIdSet = new Set<number>(state.deletedWordIds);
  const activeWords: RawCaptionWord[] = [];
  const activeSourceWords: Word[] = [];

  if (state.tracks.CAPTIONS.visible) {
    for (const cap of state.captions) {
      if (cap.deleted) continue;
      for (const w of cap.words) {
        if (deletedWordIdSet.has(w.word_id)) continue;
        // Verify word falls inside an active V1 segment (never leak captions over deleted footage)
        const mid = (w.seq_start + w.seq_end) * 0.5;
        const inV1 = activeV1.some((seg) => mid >= seg.seq_start - 0.04 && mid <= seg.seq_end + 0.04);
        if (!inV1 && activeV1.length > 0) continue;

        activeWords.push({
          word: w.word,
          start: w.seq_start,
          end: w.seq_end,
          sourceStart: w.source_start,
          key: w.key,
        });
        activeSourceWords.push({
          id: w.word_id,
          word: w.word,
          start: w.source_start,
          end: w.source_end,
        });
      }
    }
  }

  activeWords.sort((a, b) => a.start - b.start);
  activeSourceWords.sort((a, b) => a.start - b.start);

  const sourceToSeq = (sourceSec: number): number => {
    for (const sl of slices) {
      if (sourceSec >= sl.srcStart - 0.03 && sourceSec <= sl.srcEnd + 0.03) {
        const clamped = Math.max(sl.srcStart, Math.min(sl.srcEnd, sourceSec));
        return r3(sl.dstOffset + (clamped - sl.srcStart));
      }
    }
    if (slices.length > 0) {
      if (sourceSec < slices[0].srcStart) return 0;
      return totalDur;
    }
    return 0;
  };

  const seqToSource = (seqSec: number): { sourceSec: number; sliceIdx: number } => {
    const clampedSeq = Math.max(0, Math.min(totalDur, seqSec));
    for (let i = 0; i < slices.length; i++) {
      const sl = slices[i];
      const slEnd = sl.dstOffset + sl.duration;
      if (clampedSeq >= sl.dstOffset - 0.02 && clampedSeq <= slEnd + 0.02) {
        return {
          sourceSec: r3(sl.srcStart + Math.max(0, Math.min(sl.duration, clampedSeq - sl.dstOffset))),
          sliceIdx: i,
        };
      }
    }
    if (slices.length > 0) {
      const last = slices[slices.length - 1];
      return { sourceSec: last.srcEnd, sliceIdx: slices.length - 1 };
    }
    return { sourceSec: 0, sliceIdx: 0 };
  };

  return {
    editSegments,
    slices,
    totalDuration: totalDur,
    activeWords,
    activeSourceWords,
    deletedWordIdSet,
    sourceToSeq,
    seqToSource,
  };
}

/**
 * Shifts B-Roll placements, Camera Pan Keyframes, and SFX cues cleanly when a middle
 * sequence range `[cutSeqStart, cutSeqEnd]` is ripple-deleted.
 */
export function shiftAuxiliaryTracksOnRipple(params: {
  broll: BrollPlacement[];
  keyframes: PanKeyframe[];
  sfx: SfxCue[];
  shifts: RippleShiftResult[];
}): { broll: BrollPlacement[]; keyframes: PanKeyframe[]; sfx: SfxCue[] } {
  let broll = [...params.broll];
  let keyframes = [...params.keyframes];
  let sfx = [...params.sfx];

  for (const sh of params.shifts) {
    const { cutSeqStart, cutSeqEnd, removedDur } = sh;
    broll = broll
      .map((b) => {
        if (b.timeline_end <= cutSeqStart) return b;
        if (b.timeline_start >= cutSeqEnd) {
          return {
            ...b,
            timeline_start: r3(Math.max(0, b.timeline_start - removedDur)),
            timeline_end: r3(Math.max(0.2, b.timeline_end - removedDur)),
          };
        }
        // Overlaps cut: trim overlapping portion
        const nextS = b.timeline_start < cutSeqStart ? b.timeline_start : cutSeqStart;
        const nextE = b.timeline_end > cutSeqEnd ? b.timeline_end - removedDur : cutSeqStart;
        if (nextE - nextS < 0.25) return null;
        return { ...b, timeline_start: r3(nextS), timeline_end: r3(nextE) };
      })
      .filter((x): x is BrollPlacement => x !== null);

    keyframes = keyframes
      .map((kf) => {
        if (kf.time_sec < cutSeqStart) return kf;
        if (kf.time_sec > cutSeqEnd) {
          return { ...kf, time_sec: r3(Math.max(0, kf.time_sec - removedDur)) };
        }
        return null;
      })
      .filter((x): x is PanKeyframe => x !== null);

    sfx = sfx
      .map((cue) => {
        if (cue.time_sec < cutSeqStart) return cue;
        if (cue.time_sec > cutSeqEnd) {
          return { ...cue, time_sec: r3(Math.max(0, cue.time_sec - removedDur)) };
        }
        return null;
      })
      .filter((x): x is SfxCue => x !== null);
  }

  return { broll, keyframes, sfx };
}

/**
 * Zoom coordinate math helpers — exact cursor/playhead-anchored zoom from 15 px/sec to 1200 px/sec.
 */
export function timeToPx(timeSec: number, pxPerSec: number): number {
  return timeSec * pxPerSec;
}

export function pxToTime(px: number, pxPerSec: number): number {
  if (pxPerSec <= 0) return 0;
  return px / pxPerSec;
}

/**
 * Computes next `(pxPerSec, scrollLeft)` when zooming around a viewport-relative pixel `anchorViewportX`,
 * guaranteeing the timestamp under `anchorViewportX` stays pixel-locked (never jumps to 0:00).
 */
export function computeAnchoredZoom(params: {
  currentPxPerSec: number;
  targetPxPerSec: number;
  currentScrollLeft: number;
  anchorViewportX: number;
  viewportWidth: number;
  totalDuration: number;
}): { pxPerSec: number; scrollLeft: number } {
  const nextPps = Math.max(MIN_NLE_PX_PER_SEC, Math.min(MAX_NLE_PX_PER_SEC, params.targetPxPerSec));
  const anchorTime = pxToTime(params.currentScrollLeft + params.anchorViewportX, params.currentPxPerSec);
  const rawScroll = timeToPx(anchorTime, nextPps) - params.anchorViewportX;
  const maxScroll = Math.max(0, timeToPx(params.totalDuration, nextPps) - params.viewportWidth + 120);
  return {
    pxPerSec: nextPps,
    scrollLeft: Math.max(0, Math.min(maxScroll, rawScroll)),
  };
}

/**
 * Formats seconds as Premiere Pro timecode `HH:MM:SS:FF` (30fps default).
 */
export function formatPremiereTimecode(sec: number, fps = 30): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalFrames = Math.floor(safe * fps + 1e-4);
  const ff = totalFrames % fps;
  const totalSec = Math.floor(totalFrames / fps);
  const ss = totalSec % 60;
  const mm = Math.floor(totalSec / 60) % 60;
  const hh = Math.floor(totalSec / 3600);
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}:${String(ff).padStart(2, "0")}`;
}
