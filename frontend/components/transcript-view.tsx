"use client";

import { useEffect, useMemo, useRef, useState, useCallback, Fragment } from "react";
import { Search, ChevronUp, ChevronDown } from "lucide-react";
import { Segment } from "@/lib/types";
import { formatTimestamp } from "@/lib/time";
import { cn } from "@/lib/utils";

interface TranscriptViewProps {
  segments: Segment[];
  playhead: number;
  selectedRange: { start: number; end: number } | null;
  hours: boolean;
  onSeek: (seconds: number) => void;
  onUpdateRange?: (newStart: number, newEnd: number) => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}

interface SentenceItem {
  id: string;
  start: number;
  end: number;
  text: string;
  segIdx: number;
}

interface ParagraphItem {
  id: string;
  start: number;
  end: number;
  sentences: SentenceItem[];
}

interface WordEntry {
  word: string;
  norm: string;
  start: number;
  end: number;
  sentenceId: string;
}

interface SearchMatch {
  sentenceId: string;
  start: number;
  end: number;
  snippet: string;
  kind: "exact" | "phrase" | "terms";
  matchedWordRange: [number, number];
}

function normToken(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function TranscriptView({
  segments,
  playhead,
  selectedRange,
  hours,
  onSeek,
  onUpdateRange,
  searchInputRef,
}: TranscriptViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [isResultsOpen, setIsResultsOpen] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [currentMatchIndex, setCurrentMatchIndex] = useState(0);

  // 1. Parse segments into distinct sentences
  const sentences = useMemo<SentenceItem[]>(() => {
    const list: SentenceItem[] = [];

    segments.forEach((seg, segIdx) => {
      if (seg.words && seg.words.length > 0) {
        // Build sentences from word timestamps
        let currWords: typeof seg.words = [];
        seg.words.forEach((w) => {
          currWords.push(w);
          if (/[.?!]["']?$/.test(w.word.trim())) {
            const text = currWords.map((cw) => cw.word).join(" ").trim();
            if (text) {
              list.push({
                id: `s_${segIdx}_${list.length}`,
                start: currWords[0].start,
                end: currWords[currWords.length - 1].end,
                text,
                segIdx,
              });
            }
            currWords = [];
          }
        });
        if (currWords.length > 0) {
          const text = currWords.map((cw) => cw.word).join(" ").trim();
          if (text) {
            list.push({
              id: `s_${segIdx}_${list.length}`,
              start: currWords[0].start,
              end: currWords[currWords.length - 1].end,
              text,
              segIdx,
            });
          }
        }
      } else {
        // Fallback: split text by sentence punctuation and interpolate timestamps
        const textParts = seg.text
          .trim()
          .split(/(?<=[.?!])\s+/)
          .filter(Boolean);

        if (textParts.length <= 1) {
          list.push({
            id: `s_${segIdx}_${list.length}`,
            start: seg.start,
            end: seg.end,
            text: seg.text.trim(),
            segIdx,
          });
        } else {
          const totalChars = textParts.reduce((sum, p) => sum + p.length, 0);
          const dur = Math.max(0.1, seg.end - seg.start);
          let offset = seg.start;

          textParts.forEach((part) => {
            const fraction = totalChars > 0 ? part.length / totalChars : 1 / textParts.length;
            const pDur = dur * fraction;
            const sStart = offset;
            const sEnd = offset + pDur;
            offset = sEnd;

            list.push({
              id: `s_${segIdx}_${list.length}`,
              start: sStart,
              end: sEnd,
              text: part.trim(),
              segIdx,
            });
          });
        }
      }
    });

    return list;
  }, [segments]);

  // 2. Group sentences into paragraphs:
  // "start a new paragraph on a pause greater than 1.2s, or after 5 sentences or 400 characters."
  const paragraphs = useMemo<ParagraphItem[]>(() => {
    const paras: ParagraphItem[] = [];
    let currentSentences: SentenceItem[] = [];
    let currentChars = 0;

    for (let i = 0; i < sentences.length; i++) {
      const s = sentences[i];
      let shouldBreak = false;

      if (currentSentences.length > 0) {
        const prevS = currentSentences[currentSentences.length - 1];
        const pause = s.start - prevS.end;

        if (pause > 1.2) {
          shouldBreak = true;
        } else if (currentSentences.length >= 5) {
          shouldBreak = true;
        } else if (currentChars >= 400) {
          shouldBreak = true;
        }
      }

      if (shouldBreak && currentSentences.length > 0) {
        paras.push({
          id: `p_${paras.length}`,
          start: currentSentences[0].start,
          end: currentSentences[currentSentences.length - 1].end,
          sentences: currentSentences,
        });
        currentSentences = [];
        currentChars = 0;
      }

      currentSentences.push(s);
      currentChars += s.text.length;
    }

    if (currentSentences.length > 0) {
      paras.push({
        id: `p_${paras.length}`,
        start: currentSentences[0].start,
        end: currentSentences[currentSentences.length - 1].end,
        sentences: currentSentences,
      });
    }

    return paras;
  }, [sentences]);

  // Active spoken sentence: matches current playhead or persists during breath/pause between sentences
  const activeSentence = useMemo(() => {
    if (sentences.length === 0) return null;

    // 1. Direct hit
    const exact = sentences.find((s) => playhead >= s.start && playhead <= s.end);
    if (exact) return exact;

    // 2. Playhead is between sentences or during a breath/pause:
    // keep the last spoken sentence active until next sentence begins
    for (let i = sentences.length - 1; i >= 0; i--) {
      if (playhead >= sentences[i].start) {
        return sentences[i];
      }
    }

    if (playhead < sentences[0].start) {
      return sentences[0];
    }

    return null;
  }, [sentences, playhead]);

  // Active paragraph containing the active sentence
  const activeParagraphId = useMemo(() => {
    if (!activeSentence) return null;
    const p = paragraphs.find((para) =>
      para.sentences.some((st) => st.id === activeSentence.id)
    );
    return p?.id || null;
  }, [paragraphs, activeSentence]);

  // Scroll to active sentence helper: keeps the active sentence ~1/3 from the top
  const scrollToActiveSentence = useCallback(() => {
    if (!activeSentence || !containerRef.current) return;
    const el = containerRef.current.querySelector(
      `[data-sentence-id="${activeSentence.id}"]`
    ) as HTMLElement | null;

    if (el) {
      const container = containerRef.current;
      const containerRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      // True distance from the top of the container's scrollable content
      const relativeTop = elRect.top - containerRect.top + container.scrollTop;
      const targetTop = relativeTop - container.clientHeight / 3;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
    }
  }, [activeSentence]);

  // Auto-scroll ("Follow") keeps the current sentence about one third from the top
  useEffect(() => {
    if (autoScroll) {
      scrollToActiveSentence();
    }
  }, [activeSentence?.id, autoScroll, scrollToActiveSentence]);

  // 3. Build a normalized cross-sentence word stream for smart phrase / sentence / fuzzy search
  const wordStream = useMemo<WordEntry[]>(() => {
    const out: WordEntry[] = [];
    segments.forEach((seg, segIdx) => {
      if (seg.words && seg.words.length > 0) {
        let currWords: typeof seg.words = [];
        let sentCount = 0;
        const flush = () => {
          if (!currWords.length) return;
          const sid = `s_${segIdx}_${sentCount++}`;
          currWords.forEach((w) => {
            const norm = normToken(w.word);
            if (norm) out.push({ word: w.word.trim(), norm, start: w.start, end: w.end, sentenceId: sid });
          });
          currWords = [];
        };
        seg.words.forEach((w) => {
          currWords.push(w);
          if (/[.?!]["']?$/.test(w.word.trim())) flush();
        });
        flush();
      }
    });
    // Fallback to sentence-interpolated words if word timestamps are missing
    if (out.length === 0) {
      sentences.forEach((s) => {
        const toks = s.text.split(/\s+/).filter(Boolean);
        const dur = Math.max(0.1, s.end - s.start);
        toks.forEach((tok, ti) => {
          const norm = normToken(tok);
          if (!norm) return;
          const ws = s.start + (dur * ti) / Math.max(1, toks.length);
          const we = s.start + (dur * (ti + 1)) / Math.max(1, toks.length);
          out.push({ word: tok, norm, start: ws, end: we, sentenceId: s.id });
        });
      });
    }
    return out;
  }, [segments, sentences]);

  // Smart multi-tier search:
  // 1) Exact normalized word-sequence match (works across sentence/paragraph breaks & ignores punctuation)
  // 2) Proximity all-terms match when exact sequence has 0 hits (prefix/substring aware)
  const searchMatches = useMemo<SearchMatch[]>(() => {
    const rawQ = search.trim();
    if (!rawQ) return [];
    const qTokens = rawQ.split(/\s+/).map(normToken).filter(Boolean);
    if (qTokens.length === 0) return [];

    const makeSnippet = (from: number, to: number) => {
      const s = Math.max(0, from - 4);
      const e = Math.min(wordStream.length, to + 5);
      const prefix = s > 0 ? "…" : "";
      const suffix = e < wordStream.length ? "…" : "";
      return `${prefix}${wordStream.slice(s, e).map((w) => w.word).join(" ")}${suffix}`;
    };

    const exactHits: SearchMatch[] = [];
    const n = wordStream.length;
    const m = qTokens.length;

    for (let i = 0; i <= n - m; i++) {
      let ok = true;
      for (let j = 0; j < m; j++) {
        const wt = wordStream[i + j].norm;
        const qt = qTokens[j];
        if (m === 1 ? !wt.includes(qt) : (j === m - 1 ? !wt.startsWith(qt) : wt !== qt)) {
          ok = false;
          break;
        }
      }
      if (ok) {
        exactHits.push({
          sentenceId: wordStream[i].sentenceId,
          start: wordStream[i].start,
          end: wordStream[i + m - 1].end,
          snippet: makeSnippet(i, i + m),
          kind: m > 1 ? "phrase" : "exact",
          matchedWordRange: [i, i + m - 1],
        });
        if (exactHits.length >= 60) break;
      }
    }
    if (exactHits.length > 0) return exactHits;

    // Fallback: direct case-insensitive sentence substring (in case punctuation/symbols mattered)
    const rawLower = rawQ.toLowerCase();
    const sentHits: SearchMatch[] = [];
    sentences.forEach((s) => {
      if (s.text.toLowerCase().includes(rawLower)) {
        sentHits.push({
          sentenceId: s.id,
          start: s.start,
          end: s.end,
          snippet: s.text,
          kind: "exact",
          matchedWordRange: [-1, -1],
        });
      }
    });
    if (sentHits.length > 0) return sentHits.slice(0, 60);

    // Tier 2: All query tokens appearing within a 16-word sliding window (ranked by tightness)
    if (qTokens.length >= 2) {
      const termHits: SearchMatch[] = [];
      const windowSpan = Math.max(12, qTokens.length * 4);
      let lastEnd = -1;
      for (let i = 0; i < n; i++) {
        if (!qTokens.some((qt) => wordStream[i].norm.includes(qt))) continue;
        const endIdx = Math.min(n - 1, i + windowSpan);
        const found = new Set<number>();
        let furthest = i;
        for (let k = i; k <= endIdx; k++) {
          const wt = wordStream[k].norm;
          qTokens.forEach((qt, qi) => {
            if (!found.has(qi) && wt.includes(qt)) {
              found.add(qi);
              furthest = k;
            }
          });
          if (found.size === qTokens.length) break;
        }
        if (found.size === qTokens.length && i > lastEnd) {
          lastEnd = furthest;
          termHits.push({
            sentenceId: wordStream[i].sentenceId,
            start: wordStream[i].start,
            end: wordStream[furthest].end,
            snippet: makeSnippet(i, furthest + 1),
            kind: "terms",
            matchedWordRange: [i, furthest],
          });
          if (termHits.length >= 40) break;
        }
      }
      return termHits;
    }

    return [];
  }, [sentences, wordStream, search]);

  useEffect(() => {
    setCurrentMatchIndex(0);
    if (search.trim()) setIsResultsOpen(true);
  }, [search]);

  useEffect(() => {
    if (!isResultsOpen) return;
    const onOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setIsResultsOpen(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, [isResultsOpen]);

  // Jump to match: scroll transcript to the sentence AND seek video playhead to exact word time
  const jumpToMatch = useCallback(
    (index: number, shouldSeek = true, closeDropdown = false) => {
      if (searchMatches.length === 0) return;
      const safeIdx = (index + searchMatches.length) % searchMatches.length;
      setCurrentMatchIndex(safeIdx);
      const target = searchMatches[safeIdx];

      // Pause auto-follow briefly so playback doesn't pull away from the searched result
      setAutoScroll(false);
      if (closeDropdown) setIsResultsOpen(false);

      if (shouldSeek) {
        onSeek(target.start);
      }

      const el = containerRef.current?.querySelector(
        `[data-sentence-id="${target.sentenceId}"]`
      ) as HTMLElement | null;

      if (el && containerRef.current) {
        const container = containerRef.current;
        const containerRect = container.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const relativeTop = elRect.top - containerRect.top + container.scrollTop;
        const targetTop = relativeTop - container.clientHeight / 3;
        container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      }
    },
    [searchMatches, onSeek]
  );

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      jumpToMatch(currentMatchIndex + 1, true, false);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      jumpToMatch(currentMatchIndex - 1, true, false);
    } else if (e.key === "Enter") {
      e.preventDefault();
      jumpToMatch(e.shiftKey ? currentMatchIndex - 1 : currentMatchIndex + 1, true, false);
    } else if (e.key === "Escape") {
      setIsResultsOpen(false);
    }
  };

  // Multi-token highlight helper so both exact phrases and individual matched words glow cleanly
  const renderSentenceText = (text: string, isMatchTarget: boolean) => {
    const q = search.trim();
    if (!q) return text;

    const terms = Array.from(
      new Set(
        [q, ...q.split(/\s+/).filter((t) => t.replace(/[^a-zA-Z0-9]/g, "").length >= 2)]
          .sort((a, b) => b.length - a.length)
      )
    );
    const pattern = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    if (!pattern) return text;
    const regex = new RegExp(`(${pattern})`, "gi");
    const parts = text.split(regex);
    const termsLower = new Set(terms.map((t) => t.toLowerCase()));

    return parts.map((part, i) => {
      if (termsLower.has(part.toLowerCase())) {
        return (
          <mark
            key={i}
            className={cn(
              "bg-primary/30 text-inherit rounded-xs px-0.5",
              isMatchTarget && "ring-1 ring-primary bg-primary/45 font-medium"
            )}
          >
            {part}
          </mark>
        );
      }
      return <Fragment key={i}>{part}</Fragment>;
    });
  };

  return (
    <div className="h-full flex flex-col bg-panel select-none overflow-hidden">
      {/* Smart Search Header & Quiet 'Follow' Toggle */}
      <div className="h-10 px-3 border-b border-line flex items-center justify-between gap-3 shrink-0 bg-panel">
        <div ref={searchWrapRef} className="relative flex-1 max-w-md flex items-center">
          <Search
            className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-text-3 pointer-events-none"
            strokeWidth={1.6}
          />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onFocus={() => {
              if (search.trim()) setIsResultsOpen(true);
            }}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search words, phrases, or full sentences…"
            className="w-full h-7 pl-8 pr-24 text-12 bg-recessed text-text rounded-lg border border-hairline focus:bg-card focus:border-primary/50 focus:outline-none focus:ring-2 focus:ring-primary/25 placeholder:text-text-3 font-sans transition-all"
          />

          {search && (
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-0.5 text-11 text-text-3 tabular-nums">
              <span className="mr-1 font-medium">
                {searchMatches.length > 0 ? `${currentMatchIndex + 1}/${searchMatches.length}` : "0"}
              </span>
              <button
                type="button"
                onClick={() => jumpToMatch(currentMatchIndex - 1, true, false)}
                title="Previous match (↑ / Shift+Enter)"
                className="p-0.5 rounded hover:bg-hover hover:text-text cursor-pointer"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => jumpToMatch(currentMatchIndex + 1, true, false)}
                title="Next match (↓ / Enter)"
                className="p-0.5 rounded hover:bg-hover hover:text-text cursor-pointer"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setIsResultsOpen(false);
                }}
                title="Clear search"
                className="px-1 hover:text-text cursor-pointer text-12"
              >
                ×
              </button>
            </div>
          )}

          {/* Clickable Search Results Dropdown with exact timestamps */}
          {isResultsOpen && search.trim() && (
            <div className="absolute left-0 right-0 top-8 z-[120] max-h-64 overflow-y-auto rounded-xl bg-[#14161E] border border-white/15 shadow-2xl p-1.5 space-y-0.5">
              {searchMatches.length === 0 ? (
                <div className="px-3 py-4 text-center text-12 text-white/50">
                  No matches found for “{search.trim()}”
                </div>
              ) : (
                searchMatches.map((m, idx) => (
                  <button
                    key={`${m.sentenceId}_${idx}_${m.start}`}
                    type="button"
                    onClick={() => jumpToMatch(idx, true, true)}
                    className={cn(
                      "w-full px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer flex items-start gap-2.5",
                      idx === currentMatchIndex
                        ? "bg-primary/20 border border-primary/40"
                        : "border border-transparent hover:bg-white/[0.07]"
                    )}
                  >
                    <span className="shrink-0 mt-0.5 px-1.5 py-0.5 rounded bg-white/[0.08] text-[10.5px] font-mono tabular-nums text-primary font-semibold">
                      {formatTimestamp(m.start, hours)}
                    </span>
                    <span className="text-[12px] text-white/90 leading-snug line-clamp-2 flex-1">
                      {m.snippet}
                    </span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        {/* Quiet 'Follow' Auto-scroll Toggle */}
        <button
          type="button"
          onClick={() => {
            setAutoScroll((prev) => {
              const next = !prev;
              if (next) {
                setTimeout(scrollToActiveSentence, 30);
              }
              return next;
            });
          }}
          className="flex items-center gap-1.5 text-12 text-text-2 hover:text-text cursor-pointer transition-colors"
          title="Auto-scroll to current spoken line"
        >
          <div
            className={cn(
              "w-6 h-3.5 rounded-full p-0.5 transition-colors",
              autoScroll ? "bg-primary" : "bg-recessed border border-line"
            )}
          >
            <div
              className={cn(
                "w-2.5 h-2.5 rounded-full bg-white transition-transform shadow-xs",
                autoScroll ? "translate-x-2.5" : "translate-x-0"
              )}
            />
          </div>
          <span className="text-12 font-medium">Follow</span>
        </button>
      </div>

      {/* Transcript Body: Plain sans, 14px, line-height 1.55, 16px paragraph spacing */}
      <div
        ref={containerRef}
        className="flex-1 overflow-y-auto p-4 space-y-4 [scrollbar-width:none] hover:[scrollbar-width:thin] text-left"
      >
        {paragraphs.map((para, pIdx) => {
          const isCurrentParagraph = activeParagraphId === para.id;

          // Clip range calculations for this paragraph
          const isInRange =
            selectedRange !== null &&
            para.end >= selectedRange.start &&
            para.start <= selectedRange.end;

          const isContextBefore =
            selectedRange !== null &&
            !isInRange &&
            para.end < selectedRange.start &&
            selectedRange.start - para.end <= 20;

          const isContextAfter =
            selectedRange !== null &&
            !isInRange &&
            para.start > selectedRange.end &&
            para.start - selectedRange.end <= 20;

          const isBeforeRange = selectedRange !== null && para.end < selectedRange.start;
          const isAfterRange = selectedRange !== null && para.start > selectedRange.end;

          const isFirstInRange =
            isInRange &&
            (pIdx === 0 || paragraphs[pIdx - 1].end < selectedRange!.start);

          const isLastInRange =
            isInRange &&
            (pIdx === paragraphs.length - 1 || paragraphs[pIdx + 1].start > selectedRange!.end);

          return (
            <div key={para.id} className="flex items-start gap-2 group relative">
              {/* 56px Left Gutter: 11px, tertiary, tabular-nums, shown ONCE per paragraph */}
              <div className="w-[56px] min-w-[56px] text-[11px] text-text-tertiary tabular-nums font-sans select-none shrink-0 pt-0.5 text-right pr-2">
                {formatTimestamp(para.start, hours)}
              </div>

              {/* 2px Primary Rule Column at left of text column with In / Out tags at boundaries */}
              <div className="w-4 shrink-0 relative self-stretch flex justify-center select-none pointer-events-none">
                {isInRange && (
                  <div
                    className={cn(
                      "w-[2px] bg-primary absolute left-1/2 -translate-x-1/2",
                      isFirstInRange && isLastInRange
                        ? "top-1 bottom-1"
                        : isFirstInRange
                        ? "top-1 bottom-0"
                        : isLastInRange
                        ? "top-0 bottom-1"
                        : "top-0 bottom-0"
                    )}
                  />
                )}
                {(isContextBefore || isContextAfter) && (
                  <div className="w-0 border-l-2 border-dashed border-primary/35 absolute top-0.5 bottom-0.5 left-1/2 -translate-x-1/2" />
                )}
                {isFirstInRange && (
                  <span className="absolute -top-1.5 left-1/2 -translate-x-1/2 text-[11px] font-semibold text-primary leading-none bg-panel px-0.5">
                    In
                  </span>
                )}
                {isLastInRange && (
                  <span className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 text-[11px] font-semibold text-primary leading-none bg-panel px-0.5">
                    Out
                  </span>
                )}
              </div>

              {/* Text Column: Constrained to max-width 72ch, left aligned, NO bordered or tinted boxes */}
              <div
                className={cn(
                  "flex-1 max-w-[72ch] text-[14px] leading-[1.55] font-sans transition-colors duration-150 text-left relative pr-24",
                  isCurrentParagraph ? "text-text font-normal" : "text-text-2"
                )}
              >
                {onUpdateRange && selectedRange && (
                  <div className="opacity-0 group-hover:opacity-100 transition-opacity absolute right-0 top-0 flex items-center gap-1 bg-panel/90 backdrop-blur-xs pl-1.5 rounded">
                    {isBeforeRange && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateRange(Math.max(0, Math.round(para.start * 10) / 10), selectedRange.end);
                        }}
                        title="Include this context by moving clip In point here"
                        className="h-5 px-1.5 rounded text-[10px] font-medium text-primary bg-primary/10 hover:bg-primary/20 border border-primary/25 cursor-pointer whitespace-nowrap"
                      >
                        + Start here
                      </button>
                    )}
                    {isAfterRange && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateRange(selectedRange.start, Math.round(para.end * 10) / 10);
                        }}
                        title="Include this context by moving clip Out point here"
                        className="h-5 px-1.5 rounded text-[10px] font-medium text-primary bg-primary/10 hover:bg-primary/20 border border-primary/25 cursor-pointer whitespace-nowrap"
                      >
                        + End here
                      </button>
                    )}
                    {isInRange && (
                      <>
                        {para.start > selectedRange.start + 0.5 && para.start < selectedRange.end - 0.5 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateRange(Math.round(para.start * 10) / 10, selectedRange.end);
                            }}
                            title="Trim clip In point to start of this paragraph"
                            className="h-5 px-1.5 rounded text-[10px] font-medium text-text-secondary hover:text-text bg-recessed hover:bg-hover border border-hairline cursor-pointer whitespace-nowrap"
                          >
                            Set In
                          </button>
                        )}
                        {para.end < selectedRange.end - 0.5 && para.end > selectedRange.start + 0.5 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateRange(selectedRange.start, Math.round(para.end * 10) / 10);
                            }}
                            title="Trim clip Out point to end of this paragraph"
                            className="h-5 px-1.5 rounded text-[10px] font-medium text-text-secondary hover:text-text bg-recessed hover:bg-hover border border-hairline cursor-pointer whitespace-nowrap"
                          >
                            Set Out
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
                {para.sentences.map((sentence) => {
                  const isSpoken = activeSentence?.id === sentence.id;
                  const isMatchTarget =
                    searchMatches.length > 0 &&
                    searchMatches[currentMatchIndex]?.sentenceId === sentence.id;

                  return (
                    <span
                      key={sentence.id}
                      data-sentence-id={sentence.id}
                      onClick={() => onSeek(sentence.start)}
                      className={cn(
                        "cursor-pointer rounded-[4px] px-1 py-0.5 transition-colors duration-150 inline",
                        "hover:bg-hover",
                        isSpoken && "bg-primary-soft text-text font-medium"
                      )}
                    >
                      {renderSentenceText(sentence.text, isMatchTarget)}
                      {" "}
                    </span>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
