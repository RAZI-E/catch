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
  const [search, setSearch] = useState("");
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

  // Search matches calculation
  const searchMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return [];

    const matches: { sentenceId: string; start: number }[] = [];
    sentences.forEach((s) => {
      if (s.text.toLowerCase().includes(q)) {
        matches.push({ sentenceId: s.id, start: s.start });
      }
    });
    return matches;
  }, [sentences, search]);

  useEffect(() => {
    setCurrentMatchIndex(0);
  }, [search]);

  // Jump to match
  const jumpToMatch = useCallback(
    (index: number) => {
      if (searchMatches.length === 0) return;
      const safeIdx = (index + searchMatches.length) % searchMatches.length;
      setCurrentMatchIndex(safeIdx);
      const target = searchMatches[safeIdx];

      const el = containerRef.current?.querySelector(
        `[data-sentence-id="${target.sentenceId}"]`
      ) as HTMLElement | null;

      if (el && containerRef.current) {
        const container = containerRef.current;
        const targetTop = el.offsetTop - container.clientHeight / 3;
        container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      }
    },
    [searchMatches]
  );

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) {
        jumpToMatch(currentMatchIndex - 1);
      } else {
        jumpToMatch(currentMatchIndex + 1);
      }
    }
  };

  // Helper to render sentence text with search highlights (primary at 30%)
  const renderSentenceText = (text: string, isMatchTarget: boolean) => {
    const q = search.trim();
    if (!q) return text;

    const regex = new RegExp(`(${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
    const parts = text.split(regex);

    return parts.map((part, i) => {
      if (part.toLowerCase() === q.toLowerCase()) {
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
      {/* Search Header & Quiet 'Follow' Toggle */}
      <div className="h-9 px-3 border-b border-line flex items-center justify-between gap-3 shrink-0 bg-panel">
        <div className="relative flex-1 max-w-xs flex items-center">
          <Search
            className="w-3.5 h-3.5 absolute left-2 top-1/2 -translate-y-1/2 text-text-3 pointer-events-none"
            strokeWidth={1.5}
          />
          <input
            ref={searchInputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search transcript (Enter / Shift+Enter)..."
            className="w-full h-7 pl-7 pr-16 text-12 bg-recessed text-text rounded-lg border-0 focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary/55 placeholder:text-text-3 font-sans transition-all"
          />

          {search && (
            <div className="absolute right-2 top-1/2 -translate-y-1/2 flex items-center gap-1 text-11 text-text-3 tabular-nums">
              <span>
                {searchMatches.length > 0 ? `${currentMatchIndex + 1}/${searchMatches.length}` : "0"}
              </span>
              <button
                type="button"
                onClick={() => jumpToMatch(currentMatchIndex - 1)}
                title="Previous match (Shift+Enter)"
                className="p-0.5 hover:text-text cursor-pointer"
              >
                <ChevronUp className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => jumpToMatch(currentMatchIndex + 1)}
                title="Next match (Enter)"
                className="p-0.5 hover:text-text cursor-pointer"
              >
                <ChevronDown className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => setSearch("")}
                className="hover:text-text cursor-pointer text-12 ml-0.5"
              >
                ×
              </button>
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
