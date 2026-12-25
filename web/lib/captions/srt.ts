export interface WordTimestamp {
  word: string;
  start: number;
  end: number;
}

export interface SegmentTimestamp {
  start: number;
  end: number;
  text: string;
  words?: WordTimestamp[];
}

export interface BuildSrtOptions {
  words?: WordTimestamp[];
  segments?: SegmentTimestamp[];
  inSec: number;
  outSec: number;
  ratio?: "16:9" | "9:16" | "1:1" | string;
  format?: "srt" | "vtt" | "txt";
}

export interface CueItem {
  index: number;
  start: number;
  end: number;
  lines: string[];
}

interface RatioConfig {
  maxCharsPerLine: number;
  maxLines: number;
  maxDuration: number;
}

function getRatioConfig(ratio?: string): RatioConfig {
  const norm = (ratio || "").toLowerCase().replace("x", ":");
  if (norm.includes("9:16")) {
    return { maxCharsPerLine: 22, maxLines: 2, maxDuration: 3.0 };
  }
  if (norm.includes("1:1")) {
    return { maxCharsPerLine: 32, maxLines: 2, maxDuration: 4.0 };
  }
  // Default 16:9
  return { maxCharsPerLine: 42, maxLines: 2, maxDuration: 6.0 };
}

/**
 * Extracts and interpolates words within [inSec, outSec].
 * If word timestamps are missing from segments, proportionally distributes
 * each segment's duration across words by character count.
 */
export function extractWordsInRange(
  words: WordTimestamp[] | undefined,
  segments: SegmentTimestamp[] | undefined,
  inSec: number,
  outSec: number
): WordTimestamp[] {
  let allWords: WordTimestamp[] = [];

  if (words && words.length > 0) {
    allWords = words;
  } else if (segments && segments.length > 0) {
    for (const seg of segments) {
      if (seg.words && seg.words.length > 0) {
        allWords.push(...seg.words);
      } else {
        // Fallback: split segment text into words and interpolate duration by char count
        const rawTokens = seg.text.trim().split(/\s+/).filter(Boolean);
        if (rawTokens.length === 0) continue;

        const totalChars = rawTokens.reduce((sum, w) => sum + w.length, 0);
        const segDuration = Math.max(0.01, seg.end - seg.start);
        let currOffset = seg.start;

        for (const token of rawTokens) {
          const charFraction = totalChars > 0 ? token.length / totalChars : 1 / rawTokens.length;
          const wordDur = segDuration * charFraction;
          const wStart = currOffset;
          const wEnd = currOffset + wordDur;
          currOffset = wEnd;

          allWords.push({
            word: token,
            start: wStart,
            end: wEnd,
          });
        }
      }
    }
  }

  // Filter words whose start falls within [inSec, outSec]
  return allWords.filter(
    (w) => w.start >= inSec && w.start <= outSec && w.word.trim().length > 0
  );
}

/**
 * Formats cue lines (1 or 2 lines) without exceeding maxCharsPerLine.
 * Returns null if the words cannot fit into at most 2 lines.
 */
function layoutCueLines(
  words: WordTimestamp[],
  maxCharsPerLine: number
): string[] | null {
  if (words.length === 0) return null;

  const totalText = words
    .map((w) => w.word)
    .join(" ")
    .replace(/[ \t]+/g, " ")
    .trim();

  // Fits on 1 line
  if (totalText.length <= maxCharsPerLine) {
    return [totalText];
  }

  // If only 1 word and exceeds maxChars, clamp or single line
  if (words.length === 1) {
    return [totalText];
  }

  // Find best 2-line split
  let bestSplit: [string, string] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let i = 1; i < words.length; i++) {
    const l1 = words
      .slice(0, i)
      .map((w) => w.word)
      .join(" ")
      .trim();
    const l2 = words
      .slice(i)
      .map((w) => w.word)
      .join(" ")
      .trim();

    if (l1.length <= maxCharsPerLine && l2.length <= maxCharsPerLine) {
      // Score penalty calculation
      let penalty = Math.abs(l1.length - l2.length);

      // Heavy penalty for a single dangling word on line 2
      const line2WordCount = words.length - i;
      if (line2WordCount === 1) {
        penalty += 120;
      }

      // Bonus if split occurs after punctuation (comma, semicolon, colon)
      const lastWordL1 = words[i - 1].word;
      if (/[,;:]$/.test(lastWordL1)) {
        penalty -= 40;
      }

      if (penalty < bestScore) {
        bestScore = penalty;
        bestSplit = [l1, l2];
      }
    }
  }

  return bestSplit;
}

/**
 * Clean cue text to conform to SRT rules:
 * - Keep capitalization & punctuation
 * - Trim whitespace
 * - Collapse repeated spaces
 * - Never include "-->"
 */
export function sanitizeCueText(text: string): string {
  return text
    .replace(/[ \t]+/g, " ")
    .replace(/-->/g, "->")
    .trim();
}

/**
 * Formats seconds into HH:MM:SS,mmm (comma separator for SRT)
 */
export function formatSrtTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const totalMs = Math.round(seconds * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const millis = totalMs % 1000;

  const hh = String(hours).padStart(2, "0");
  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  const mmm = String(millis).padStart(3, "0");

  return `${hh}:${mm}:${ss},${mmm}`;
}

/**
 * Formats seconds into HH:MM:SS.mmm (dot separator for VTT)
 */
export function formatVttTimestamp(seconds: number): string {
  return formatSrtTimestamp(seconds).replace(",", ".");
}

/**
 * Generates the standardized caption filename:
 * {sanitized-title}_{ratio-with-x}_{inSec}-{outSec}.{ext}
 */
export function getCaptionFilename({
  title,
  ratio = "16:9",
  inSec,
  outSec,
  format = "srt",
}: {
  title: string;
  ratio?: string;
  inSec: number;
  outSec: number;
  format?: "srt" | "vtt" | "txt";
}): string {
  const sanitizedTitle =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "clip";

  const ratioWithX = ratio.toLowerCase().includes("9:16")
    ? "9x16"
    : ratio.toLowerCase().includes("1:1")
    ? "1x1"
    : "16x9";

  const inRound = Math.round(inSec);
  const outRound = Math.round(outSec);

  return `${sanitizedTitle}_${ratioWithX}_${inRound}-${outRound}.${format}`;
}

export const generateSrtFilename = getCaptionFilename;

/**
 * Pure function: buildSrt({ words | segments, inSec, outSec, ratio }) => string
 */
export function buildSrt({
  words,
  segments,
  inSec,
  outSec,
  ratio = "16:9",
}: BuildSrtOptions): string {
  const clipDuration = Math.max(0.1, outSec - inSec);
  const inRangeWords = extractWordsInRange(words, segments, inSec, outSec);

  if (inRangeWords.length === 0) {
    return "";
  }

  // Adjust word timestamps so they are relative to inSec
  const relWords: WordTimestamp[] = inRangeWords.map((w) => ({
    word: w.word,
    start: Math.max(0, w.start - inSec),
    end: Math.max(0, w.end - inSec),
  }));

  const config = getRatioConfig(ratio);
  const { maxCharsPerLine, maxDuration } = config;

  // Group words into cues
  const cueWordGroups: WordTimestamp[][] = [];
  let currentGroup: WordTimestamp[] = [];

  for (let i = 0; i < relWords.length; i++) {
    const word = relWords[i];

    if (currentGroup.length === 0) {
      currentGroup.push(word);
      continue;
    }

    const prevWord = currentGroup[currentGroup.length - 1];
    const endsWithSentencePunctuation = /[.?!]["']?$/.test(prevWord.word);

    // 1. Break at sentence-ending punctuation first
    if (endsWithSentencePunctuation) {
      cueWordGroups.push(currentGroup);
      currentGroup = [word];
      continue;
    }

    // 2. Check duration limit
    const cueDurWithWord = word.end - currentGroup[0].start;
    if (cueDurWithWord > maxDuration) {
      cueWordGroups.push(currentGroup);
      currentGroup = [word];
      continue;
    }

    // 3. Check character / line limits
    const candidateGroup = [...currentGroup, word];
    const lines = layoutCueLines(candidateGroup, maxCharsPerLine);
    if (!lines) {
      // Cannot fit in 2 lines without overflowing line length
      cueWordGroups.push(currentGroup);
      currentGroup = [word];
      continue;
    }

    // Fits in current cue
    currentGroup.push(word);
  }

  if (currentGroup.length > 0) {
    cueWordGroups.push(currentGroup);
  }

  // Assign cue timings and format
  const cues: CueItem[] = [];
  let prevCueEnd = 0;

  for (let i = 0; i < cueWordGroups.length; i++) {
    const group = cueWordGroups[i];
    const lines = layoutCueLines(group, maxCharsPerLine) || [
      group.map((w) => w.word).join(" "),
    ];

    // Cue start: first cue starts at 00:00:00,000; subsequent cues start at first word start
    let cueStart = i === 0 ? 0.0 : group[0].start;
    if (cueStart < prevCueEnd) {
      cueStart = prevCueEnd;
    }

    // Next cue start (to prevent overlapping)
    const nextCueStart =
      i < cueWordGroups.length - 1
        ? cueWordGroups[i + 1][0].start
        : clipDuration;

    // Last word's end plus up to 0.15s padding, capped at next cue's start
    const lastWordEnd = group[group.length - 1].end;
    let cueEnd = lastWordEnd + 0.15;

    // Minimum cue duration 0.8s (extend into following gap if needed, never overlap next cue)
    if (cueEnd - cueStart < 0.8) {
      cueEnd = Math.max(cueEnd, cueStart + 0.8);
    }

    // Cap at next cue start (or clip duration)
    if (cueEnd > nextCueStart) {
      cueEnd = nextCueStart;
    }

    // Clamp duration to maxDuration
    if (cueEnd - cueStart > maxDuration) {
      cueEnd = cueStart + maxDuration;
    }

    // Clamp last cue to clip duration
    if (cueEnd > clipDuration) {
      cueEnd = clipDuration;
    }

    // Ensure monotonic timestamps: cueEnd must be strictly greater than cueStart
    if (cueEnd <= cueStart) {
      cueEnd = cueStart + 0.05;
    }

    prevCueEnd = cueEnd;

    cues.push({
      index: i + 1,
      start: cueStart,
      end: cueEnd,
      lines: lines.map(sanitizeCueText).filter(Boolean),
    });
  }

  // Build SRT string: UTF-8 without BOM, CRLF (\r\n) line endings
  const srtBlocks: string[] = [];
  for (const cue of cues) {
    if (cue.lines.length === 0) continue;
    const timecode = `${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}`;
    const text = cue.lines.join("\r\n");
    srtBlocks.push(`${cue.index}\r\n${timecode}\r\n${text}\r\n`);
  }

  return srtBlocks.join("\r\n");
}

/**
 * Formats transcript as WebVTT
 */
export function buildVtt(options: BuildSrtOptions): string {
  const srt = buildSrt(options);
  if (!srt) return "";
  // WebVTT uses dots instead of commas
  const vttBody = srt
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2");
  return `WEBVTT\r\n\r\n${vttBody}`;
}

/**
 * Formats transcript as plain TXT
 */
export function buildTxt({
  words,
  segments,
  inSec,
  outSec,
}: BuildSrtOptions): string {
  const inRangeWords = extractWordsInRange(words, segments, inSec, outSec);
  if (inRangeWords.length === 0) return "";
  return inRangeWords
    .map((w) => w.word)
    .join(" ")
    .replace(/[ \t]+/g, " ")
    .trim();
}

