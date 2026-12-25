"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import {
  Sparkles,
  MessageSquare,
  Lightbulb,
  X,
  Send,
  RotateCcw,
  Trash2,
  Check,
  Download,
  AlertTriangle,
  HelpCircle,
  Bug,
  Camera,
  Info,
  ChevronDown,
  ChevronUp,
} from "lucide-react";
import { apiFetch, safeJson } from "@/lib/api";
import { Clip } from "@/lib/types";
import { formatTimestamp } from "@/lib/time";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

interface LessonItem {
  id: string;
  rule: string;
  scope: string;
  scope_id?: string | null;
  category?: string | null;
  aspect?: string | null;
  signal?: string | null;
  confidence: number;
  is_active: boolean;
  source_feedback?: string;
  created_at?: string;
}

interface ChatMessage {
  id: string;
  sender: "user" | "catch";
  text: string;
  ruleCreated?: string;
  lessonId?: string;
  command?: string;
  appliedNotes?: string[];
}

interface SuggestionItem {
  id: string;
  type: "idea" | "bug" | "confusing";
  text: string;
  email?: string | null;
  has_screenshot?: boolean;
  diagnostics?: Record<string, any> | null;
  status: "sent" | "queued";
  created_at?: string | null;
}

interface TeachCatchPanelProps {
  isOpen: boolean;
  onClose: () => void;
  selectedClip: Clip | null;
  videoId?: string;
  onRegenerateWithLessons?: () => void;
  onFeedbackApplied?: (payload: {
    reranked_clips?: Clip[] | null;
    added_clip?: Clip | null;
    adjusted_range?: { clip_id: string; start: number; end: number } | null;
  }) => void;
}

export interface SlashCommand {
  cmd: string;
  title: string;
  description: string;
  example: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    cmd: "/you-missed",
    title: "You missed a moment",
    description: "Teach Catch about a moment, quote, or topic it didn't clip",
    example: "/you-missed the joke about AI agents at 14:20",
  },
  {
    cmd: "/make-it-better",
    title: "Make clip better",
    description: "Suggest improvements to pacing, timing, hook, or boundaries",
    example: "/make-it-better cut the silence right before the punchline",
  },
  {
    cmd: "/hook-too-late",
    title: "Hook starts too late",
    description: "Start clips right at the punchy hook without long intro",
    example: "/hook-too-late jump straight into the first sentence",
  },
  {
    cmd: "/end-earlier",
    title: "Cut off earlier",
    description: "End clip crisply right after punchline or takeaway",
    example: "/end-earlier stop right after the laugh",
  },
  {
    cmd: "/too-short",
    title: "Clip is too short",
    description: "Keep more context so the thought isn't cut off",
    example: "/too-short include the conclusion sentence",
  },
  {
    cmd: "/style",
    title: "Set editing style",
    description: "Set global style preferences (punchy, story, educational)",
    example: "/style high energy with fast payoff",
  },
];

const QUICK_CHIPS = [
  "Hook too late",
  "Ended mid-sentence",
  "Make this shorter",
  "Boring topic",
  "Great hook",
  "Wrong tone",
];

const SUGGESTIONS_QUEUE_KEY = "catch_suggestions_offline_queue";

export function TeachCatchPanel({
  isOpen,
  onClose,
  selectedClip,
  videoId = "",
  onRegenerateWithLessons,
  onFeedbackApplied,
}: TeachCatchPanelProps) {
  // Navigation tabs: "clips" (chat & lessons) vs "ideas" (product suggestions)
  const [activeTab, setActiveTab] = useState<"clips" | "ideas">("clips");
  const [clipsSubTab, setClipsSubTab] = useState<"chat" | "lessons">("chat");

  // Docking & Width state
  const [isWide, setIsWide] = useState(true);
  const [panelWidth, setPanelWidth] = useState(380);
  const isResizingRef = useRef(false);

  // Focus refs
  const clipsInputRef = useRef<HTMLInputElement>(null);
  const ideasTextareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Tab 1 (Clips) State
  const [inputText, setInputText] = useState("");
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false);
  const [attachedClip, setAttachedClip] = useState<Clip | null>(selectedClip);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "welcome",
      sender: "catch",
      text: "Tell me what to improve about this clip or your style in general. I'll translate your feedback into reusable editing rules and apply them to future generations.",
    },
  ]);
  const [lessons, setLessons] = useState<LessonItem[]>([]);
  const [learningReport, setLearningReport] = useState<any>(null);
  const [learnedProfile, setLearnedProfile] = useState<any>(null);
  const [isLoadingLessons, setIsLoadingLessons] = useState(false);
  const [isRetraining, setIsRetraining] = useState(false);
  const loadedHistoryVideoRef = useRef<string | null>(null);

  // Tab 2 (App Ideas) State
  const [ideaType, setIdeaType] = useState<"idea" | "bug" | "confusing">("idea");
  const [ideaText, setIdeaText] = useState("");
  const [ideaEmail, setIdeaEmail] = useState("");
  const [includeScreenshot, setIncludeScreenshot] = useState(false);
  const [screenshotData, setScreenshotData] = useState<string | null>(null);
  const [isCapturingScreenshot, setIsCapturingScreenshot] = useState(false);
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [showDiagnosticsDetails, setShowDiagnosticsDetails] = useState(false);
  const [honeypotValue, setHoneypotValue] = useState("");
  const [isSubmittingIdea, setIsSubmittingIdea] = useState(false);
  const [suggestions, setSuggestions] = useState<SuggestionItem[]>([]);
  const [isLoadingSuggestions, setIsLoadingSuggestions] = useState(false);

  // Sync window width for docking (>= 1200 is docked, < 1200 is overlay)
  useEffect(() => {
    const handleResize = () => {
      setIsWide(window.innerWidth >= 1200);
    };
    handleResize();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Restore saved width from localStorage
  useEffect(() => {
    try {
      const savedWidth = localStorage.getItem("catch_teach_sidebar_width");
      if (savedWidth) {
        const parsed = parseInt(savedWidth, 10);
        if (!isNaN(parsed) && parsed >= 320 && parsed <= 520) {
          setPanelWidth(parsed);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  // Sync attached clip when selection changes if panel is open
  useEffect(() => {
    if (selectedClip) {
      setAttachedClip(selectedClip);
    }
  }, [selectedClip]);

  // Focus composer when opening
  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        if (activeTab === "clips") {
          clipsInputRef.current?.focus();
        } else {
          ideasTextareaRef.current?.focus();
        }
      }, 60);
      return () => clearTimeout(timer);
    }
  }, [isOpen, activeTab]);

  // Keyboard shortcut: Esc closes and returns focus to top bar button
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        window.dispatchEvent(new CustomEvent("catch:focus-teach-button"));
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  // Drag resizer
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isResizingRef.current) return;
      const newWidth = Math.max(320, Math.min(520, window.innerWidth - e.clientX));
      setPanelWidth(newWidth);
      try {
        localStorage.setItem("catch_teach_sidebar_width", String(newWidth));
      } catch {
        // ignore
      }
    };
    const handleMouseUp = () => {
      if (isResizingRef.current) {
        isResizingRef.current = false;
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      }
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, []);

  // Scroll chat messages
  useEffect(() => {
    if (activeTab === "clips" && clipsSubTab === "chat") {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages, activeTab, clipsSubTab]);

  // Fetch lessons data, learned style profile, and persisted feedback history
  const fetchLessonsData = useCallback(async () => {
    setIsLoadingLessons(true);
    try {
      const historyUrl = videoId
        ? `/api/feedback/history?video_id=${encodeURIComponent(videoId)}&limit=30`
        : `/api/feedback/history?limit=20`;
      const [lRes, rRes, pRes, hRes] = await Promise.all([
        apiFetch("/api/lessons"),
        apiFetch("/api/learning/report"),
        apiFetch("/api/feedback/profile"),
        apiFetch(historyUrl),
      ]);
      const [lData, rData, pData, hData] = await Promise.all([
        safeJson(lRes),
        safeJson(rRes),
        pRes.ok ? safeJson(pRes) : Promise.resolve(null),
        hRes.ok ? safeJson(hRes) : Promise.resolve(null),
      ]);
      setLessons(lData.lessons || []);
      setLearningReport(rData);
      if (pData) setLearnedProfile(pData);

      const historyRows = hData?.history || [];
      if (historyRows.length > 0 && loadedHistoryVideoRef.current !== (videoId || "__global__")) {
        loadedHistoryVideoRef.current = videoId || "__global__";
        const restored: ChatMessage[] = [
          {
            id: "welcome",
            sender: "catch",
            text: "Tell me what to improve about this clip or your style in general. I'll translate your feedback into reusable editing rules and apply them to future generations.",
          },
        ];
        for (const row of historyRows) {
          restored.push({
            id: `hist_u_${row.id}`,
            sender: "user",
            text: row.feedback_text,
          });
          restored.push({
            id: `hist_c_${row.id}`,
            sender: "catch",
            text: row.action_taken === "reinforced_lesson"
              ? `Reinforced rule: "${row.interpreted_rule}"`
              : `Learned rule: "${row.interpreted_rule}"`,
            ruleCreated: row.interpreted_rule,
          });
        }
        setMessages(restored);
      }
    } catch {
      // ignore
    } finally {
      setIsLoadingLessons(false);
    }
  }, [videoId]);

  const handleRetrainReranker = async () => {
    if (isRetraining) return;
    setIsRetraining(true);
    try {
      const res = await apiFetch("/api/learning/retrain", { method: "POST" });
      const data = await safeJson(res);
      if (data?.status === "trained") {
        toast.success(`Reranker trained (${Math.round((data.accuracy || 0) * 100)}% fit on ${data.labels_count} labels)`);
        fetchLessonsData();
      } else if (data?.status === "insufficient_data") {
        toast.info(`Need at least 5 rated/saved/exported clips to train (currently ${data.count || 0}).`);
      } else {
        toast.error("Failed to retrain reranker");
      }
    } catch {
      toast.error("Failed to retrain reranker");
    } finally {
      setIsRetraining(false);
    }
  };

  // Fetch suggestions history
  const fetchSuggestionsData = useCallback(async () => {
    setIsLoadingSuggestions(true);
    try {
      const res = await apiFetch("/api/suggestions");
      const data = await safeJson(res);
      const serverSuggestions: SuggestionItem[] = data.suggestions || [];

      // Combine with local queued suggestions
      let queuedSuggestions: SuggestionItem[] = [];
      try {
        const queuedRaw = localStorage.getItem(SUGGESTIONS_QUEUE_KEY);
        if (queuedRaw) {
          queuedSuggestions = JSON.parse(queuedRaw);
        }
      } catch {
        // ignore
      }

      setSuggestions([...queuedSuggestions, ...serverSuggestions]);
    } catch {
      // If server unreachable, load local queued
      try {
        const queuedRaw = localStorage.getItem(SUGGESTIONS_QUEUE_KEY);
        if (queuedRaw) {
          setSuggestions(JSON.parse(queuedRaw));
        }
      } catch {
        // ignore
      }
    } finally {
      setIsLoadingSuggestions(false);
    }
  }, []);

  // Load data when opening
  useEffect(() => {
    if (isOpen) {
      if (activeTab === "clips") {
        fetchLessonsData();
      } else {
        fetchSuggestionsData();
      }
    }
  }, [isOpen, activeTab, fetchLessonsData, fetchSuggestionsData]);

  // Offline queue flusher
  const flushQueuedSuggestions = useCallback(async () => {
    try {
      const queuedRaw = localStorage.getItem(SUGGESTIONS_QUEUE_KEY);
      if (!queuedRaw) return;
      const queuedList: any[] = JSON.parse(queuedRaw);
      if (!queuedList || queuedList.length === 0) return;

      const remaining: any[] = [];
      for (const item of queuedList) {
        try {
          const res = await apiFetch("/api/suggestions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              type: item.type,
              text: item.text,
              email: item.email || null,
              screenshot: item.screenshot || null,
              diagnostics: item.diagnostics || null,
            }),
          });
          if (!res.ok) {
            remaining.push(item);
          }
        } catch {
          remaining.push(item);
        }
      }
      localStorage.setItem(SUGGESTIONS_QUEUE_KEY, JSON.stringify(remaining));
      if (remaining.length < queuedList.length) {
        fetchSuggestionsData();
      }
    } catch {
      // ignore
    }
  }, [fetchSuggestionsData]);

  useEffect(() => {
    if (isOpen) {
      flushQueuedSuggestions();
    }
  }, [isOpen, flushQueuedSuggestions]);

  // Handle Tab 1 Feedback submission
  const handleSubmitFeedback = async (feedbackText: string) => {
    const text = feedbackText.trim();
    if (!text || isSubmittingFeedback) return;

    setInputText("");
    const userMsgId = `user_${Date.now()}`;
    setMessages((prev) => [...prev, { id: userMsgId, sender: "user", text }]);
    setIsSubmittingFeedback(true);

    try {
      const res = await apiFetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          feedback: text,
          clip: attachedClip
            ? {
                id: attachedClip.id,
                title: attachedClip.title,
                hook: attachedClip.hook,
                type: attachedClip.type,
                start: attachedClip.start,
                end: attachedClip.end,
              }
            : null,
          video_id: videoId || null,
        }),
      });

      const data = await safeJson(res);
      if (res.ok) {
        const appliedNotes: string[] = [];
        if (data.adjusted_range) appliedNotes.push("Adjusted clip timing");
        if (data.added_clip) appliedNotes.push(`Added "${data.added_clip.title}"`);
        if (data.reranked_clips && data.reranked_clips.length > 0) appliedNotes.push("Updated clip ranking");

        if (onFeedbackApplied && (data.reranked_clips || data.added_clip || data.adjusted_range)) {
          onFeedbackApplied({
            reranked_clips: data.reranked_clips,
            added_clip: data.added_clip,
            adjusted_range: data.adjusted_range,
          });
        }

        const catchReply = data.explanation || `Got it! I created a new lesson: "${data.rule}".`;
        setMessages((prev) => [
          ...prev,
          {
            id: `catch_${Date.now()}`,
            sender: "catch",
            text: catchReply,
            ruleCreated: data.rule,
            lessonId: data.lesson_id,
            command: data.command,
            appliedNotes,
          },
        ]);
        fetchLessonsData();
      } else {
        toast.error("Could not process feedback");
      }
    } catch {
      toast.error("Feedback failed to send");
    } finally {
      setIsSubmittingFeedback(false);
    }
  };

  const handleToggleLesson = async (lessonId: string, currentActive: boolean) => {
    try {
      await apiFetch(`/api/lessons/${lessonId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !currentActive }),
      });
      setLessons((prev) =>
        prev.map((l) => (l.id === lessonId ? { ...l, is_active: !currentActive } : l))
      );
    } catch {
      toast.error("Failed to update lesson");
    }
  };

  const handleScopeChange = async (lessonId: string, newScope: string) => {
    try {
      await apiFetch(`/api/lessons/${lessonId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: newScope }),
      });
      setLessons((prev) =>
        prev.map((l) => (l.id === lessonId ? { ...l, scope: newScope } : l))
      );
      toast.success(`Lesson scope updated to: ${newScope}`);
    } catch {
      toast.error("Failed to update scope");
    }
  };

  const handleDeleteLesson = async (lessonId: string) => {
    try {
      await apiFetch(`/api/lessons/${lessonId}`, { method: "DELETE" });
      setLessons((prev) => prev.filter((l) => l.id !== lessonId));
      toast.success("Lesson removed");
    } catch {
      toast.error("Failed to delete lesson");
    }
  };

  // Screenshot capture for App Ideas
  const handleToggleScreenshot = async (checked: boolean) => {
    setIncludeScreenshot(checked);
    if (!checked) {
      setScreenshotData(null);
      return;
    }

    setIsCapturingScreenshot(true);
    try {
      if (typeof window !== "undefined" && (window as any).catchDesktop?.captureScreenshot) {
        const b64 = await (window as any).catchDesktop.captureScreenshot();
        if (b64) {
          setScreenshotData(b64);
          setIsCapturingScreenshot(false);
          return;
        }
      }

      // Fallback: simple visual snapshot using canvas representation
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#171A21";
        ctx.fillRect(0, 0, 640, 360);
        ctx.fillStyle = "#6A49F0";
        ctx.fillRect(20, 20, 100, 30);
        ctx.fillStyle = "#EFF0F4";
        ctx.font = "14px sans-serif";
        ctx.fillText("Catch Window Snapshot", 30, 40);
        ctx.fillStyle = "#5F6573";
        ctx.font = "12px sans-serif";
        ctx.fillText(`Window size: ${window.innerWidth} x ${window.innerHeight}`, 30, 90);
        ctx.fillText(`Timestamp: ${new Date().toLocaleTimeString()}`, 30, 115);
      }
      setScreenshotData(canvas.toDataURL("image/jpeg", 0.75));
    } catch (err) {
      toast.error("Could not capture screenshot");
      setIncludeScreenshot(false);
      setScreenshotData(null);
    } finally {
      setIsCapturingScreenshot(false);
    }
  };

  // Diagnostics payload (strictly sanitized, no video titles, URLs, transcripts, or keys)
  const diagnosticsData = {
    app_version: "1.0.0",
    platform: typeof window !== "undefined" ? (window as any).catchWindow?.platform || navigator.platform : "unknown",
    screen: typeof window !== "undefined" ? `${window.innerWidth}x${window.innerHeight}` : "1920x1080",
    theme: typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light",
    backend_status: "ready",
  };

  // Handle Tab 2 Idea submission
  const handleSubmitIdea = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = ideaText.trim();
    if (!text || isSubmittingIdea) return;

    if (text.length > 2000) {
      toast.error("Please limit your suggestion to 2,000 characters.");
      return;
    }

    setIsSubmittingIdea(true);
    const suggestionPayload = {
      type: ideaType,
      text,
      email: ideaEmail.trim() || null,
      screenshot: includeScreenshot && screenshotData ? screenshotData : null,
      diagnostics: includeDiagnostics ? diagnosticsData : null,
      honeypot: honeypotValue || null,
    };

    try {
      const res = await apiFetch("/api/suggestions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(suggestionPayload),
      });

      if (res.ok) {
        toast.success("Thank you! Your feedback has been received.");
        setIdeaText("");
        setIdeaEmail("");
        setIncludeScreenshot(false);
        setScreenshotData(null);
        fetchSuggestionsData();
      } else {
        throw new Error("Server rejected suggestion");
      }
    } catch {
      // Offline fallback: queue locally
      const offlineItem: SuggestionItem = {
        id: `queued_${Date.now()}`,
        type: ideaType,
        text,
        email: ideaEmail.trim() || null,
        has_screenshot: !!(includeScreenshot && screenshotData),
        diagnostics: includeDiagnostics ? diagnosticsData : null,
        status: "queued",
        created_at: new Date().toISOString(),
      };

      try {
        const queuedRaw = localStorage.getItem(SUGGESTIONS_QUEUE_KEY);
        const list = queuedRaw ? JSON.parse(queuedRaw) : [];
        list.unshift(offlineItem);
        localStorage.setItem(SUGGESTIONS_QUEUE_KEY, JSON.stringify(list));
      } catch {
        // ignore
      }

      setSuggestions((prev) => [offlineItem, ...prev]);
      toast.info("Offline: suggestion queued and will sync automatically.");
      setIdeaText("");
      setIdeaEmail("");
      setIncludeScreenshot(false);
      setScreenshotData(null);
    } finally {
      setIsSubmittingIdea(false);
    }
  };

  const handleDeleteSuggestion = async (sugId: string) => {
    // If it's a locally queued item
    if (sugId.startsWith("queued_")) {
      try {
        const queuedRaw = localStorage.getItem(SUGGESTIONS_QUEUE_KEY);
        if (queuedRaw) {
          const list = JSON.parse(queuedRaw).filter((i: any) => i.id !== sugId);
          localStorage.setItem(SUGGESTIONS_QUEUE_KEY, JSON.stringify(list));
        }
      } catch {
        // ignore
      }
      setSuggestions((prev) => prev.filter((s) => s.id !== sugId));
      toast.success("Suggestion removed");
      return;
    }

    try {
      await apiFetch(`/api/suggestions/${sugId}`, { method: "DELETE" });
      setSuggestions((prev) => prev.filter((s) => s.id !== sugId));
      toast.success("Suggestion removed");
    } catch {
      toast.error("Failed to delete suggestion");
    }
  };

  // Autocomplete slash commands
  const isTypingCommand = inputText.startsWith("/") && !inputText.includes(" ");
  const filteredCommands = SLASH_COMMANDS.filter((c) =>
    c.cmd.toLowerCase().startsWith(inputText.toLowerCase())
  );
  const showCommandMenu = isTypingCommand && filteredCommands.length > 0;

  if (!isOpen) return null;

  return (
    <>
      {/* Scrim Backdrop for narrow screens (< 1200px) */}
      {!isWide && (
        <div
          onClick={onClose}
          className="fixed inset-0 top-12 bg-black/40 backdrop-blur-xs z-40 transition-opacity motion-reduce:transition-none"
          aria-hidden="true"
        />
      )}

      {/* Semantic Sidebar */}
      <aside
        aria-label="Teach Catch sidebar"
        style={{ width: `${panelWidth}px` }}
        className={cn(
          "bg-card border-l border-line shadow-card flex flex-col z-50 select-none overflow-hidden",
          "transition-all duration-[220ms] ease-out motion-reduce:transition-none",
          isWide
            ? "relative shrink-0 h-full"
            : "fixed top-12 right-0 bottom-0"
        )}
      >
        {/* Left Drag Resizer Handle */}
        <div
          onMouseDown={() => {
            isResizingRef.current = true;
            document.body.style.cursor = "ew-resize";
            document.body.style.userSelect = "none";
          }}
          className="absolute -left-1 top-0 bottom-0 w-2.5 hover:bg-primary/50 cursor-ew-resize z-50 transition-colors"
          title="Drag to resize sidebar (320px - 520px)"
        />

        {/* Sidebar Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-line bg-panel/90 shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-6 h-6 rounded-md bg-primary/10 text-primary flex items-center justify-center">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
            <h2 className="text-13 font-semibold text-text flex items-center gap-1.5">
              Teach Catch
              <span className="text-[10px] px-1 py-0.2 rounded font-mono bg-recessed text-text-3 border border-line">
                F
              </span>
            </h2>
          </div>
          <button
            onClick={() => {
              onClose();
              window.dispatchEvent(new CustomEvent("catch:focus-teach-button"));
            }}
            aria-label="Close sidebar"
            className="p-1 rounded-md text-text-2 hover:text-text hover:bg-recessed transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Two Main Tabs: Clips vs App ideas */}
        <div className="grid grid-cols-2 border-b border-line bg-recessed/40 text-12 font-medium shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab("clips")}
            className={cn(
              "py-2.5 px-3 flex items-center justify-center gap-1.5 transition-colors cursor-pointer border-b-2",
              activeTab === "clips"
                ? "border-primary text-primary bg-card font-semibold"
                : "border-transparent text-text-2 hover:text-text"
            )}
          >
            <MessageSquare className="w-3.5 h-3.5" />
            Clips
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("ideas")}
            className={cn(
              "py-2.5 px-3 flex items-center justify-center gap-1.5 transition-colors cursor-pointer border-b-2",
              activeTab === "ideas"
                ? "border-primary text-primary bg-card font-semibold"
                : "border-transparent text-text-2 hover:text-text"
            )}
          >
            <Lightbulb className="w-3.5 h-3.5" />
            App ideas
          </button>
        </div>

        {/* TAB 1: CLIPS (Chat & Lessons) */}
        {activeTab === "clips" && (
          <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
            {/* Sub-navigation for Clips: Chat vs Lessons */}
            <div className="flex items-center justify-between px-3 py-1.5 border-b border-line bg-panel/60 text-11 shrink-0">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setClipsSubTab("chat")}
                  className={cn(
                    "px-2 py-0.5 rounded transition-colors cursor-pointer",
                    clipsSubTab === "chat" ? "bg-card text-text font-semibold shadow-xs" : "text-text-3 hover:text-text"
                  )}
                >
                  Feedback chat
                </button>
                <button
                  type="button"
                  onClick={() => setClipsSubTab("lessons")}
                  className={cn(
                    "px-2 py-0.5 rounded transition-colors cursor-pointer flex items-center gap-1",
                    clipsSubTab === "lessons" ? "bg-card text-text font-semibold shadow-xs" : "text-text-3 hover:text-text"
                  )}
                >
                  What Catch learned
                  {lessons.length > 0 && (
                    <span className="text-[10px] px-1 rounded-full bg-primary/15 text-primary font-mono">
                      {lessons.length}
                    </span>
                  )}
                </button>
              </div>

              {learningReport?.profile_version && (
                <span className="text-[10px] font-mono text-text-3">
                  v{learningReport.profile_version}
                </span>
              )}
            </div>

            {clipsSubTab === "chat" ? (
              <>
                {/* Active Context Chip or Empty State */}
                <div className="p-3 border-b border-line bg-panel/40 shrink-0">
                  {attachedClip ? (
                    <div className="flex items-center justify-between gap-2 p-2 rounded-lg bg-card border border-line text-11 shadow-xs">
                      <div className="truncate">
                        <span className="text-text-3 font-medium">Clip context: </span>
                        <span className="text-text font-semibold">{attachedClip.title}</span>
                        <span className="text-text-3 ml-1 tabular-nums font-mono">
                          ({formatTimestamp(attachedClip.start)} - {formatTimestamp(attachedClip.end)})
                        </span>
                      </div>
                      <button
                        onClick={() => setAttachedClip(null)}
                        title="Detach clip context (give global feedback)"
                        className="text-text-3 hover:text-text shrink-0 p-0.5"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div className="p-2.5 rounded-lg bg-card border border-line text-11 space-y-1">
                      <div className="text-text-2 flex items-center justify-between">
                        <span>Select a clip to give feedback, or teach Catch general preferences.</span>
                        {selectedClip && (
                          <button
                            onClick={() => setAttachedClip(selectedClip)}
                            className="text-primary hover:underline font-semibold shrink-0 ml-2 cursor-pointer"
                          >
                            Attach clip
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Quick Feedback Chips */}
                  <div className="flex flex-wrap gap-1.5 mt-2.5">
                    {QUICK_CHIPS.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => handleSubmitFeedback(chip)}
                        disabled={isSubmittingFeedback}
                        className="px-2 py-0.5 rounded-full text-11 bg-recessed hover:bg-card border border-line text-text-2 hover:text-text transition-colors cursor-pointer select-none"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Messages Feed */}
                <div className="flex-1 overflow-y-auto p-4 space-y-3 min-h-0">
                  {messages.map((m) => (
                    <div
                      key={m.id}
                      className={cn(
                        "flex flex-col text-12 max-w-[88%]",
                        m.sender === "user" ? "ml-auto items-end" : "mr-auto items-start"
                      )}
                    >
                      <div
                        className={cn(
                          "p-2.5 rounded-xl leading-relaxed",
                          m.sender === "user"
                            ? "bg-primary text-white rounded-br-xs"
                            : "bg-panel text-text border border-line rounded-bl-xs"
                        )}
                      >
                        {m.sender === "user" && m.text.startsWith("/") ? (
                          (() => {
                            const parts = m.text.split(" ");
                            const cmd = parts[0];
                            const rest = parts.slice(1).join(" ");
                            return (
                              <div className="space-y-1">
                                <span className="inline-block px-1.5 py-0.2 rounded text-[10px] font-mono font-bold uppercase bg-white/25 text-white border border-white/30 shadow-xs">
                                  {cmd}
                                </span>
                                {rest && <p className="leading-relaxed whitespace-pre-wrap">{rest}</p>}
                              </div>
                            );
                          })()
                        ) : (
                          <>
                            {m.command && (
                              <div className="mb-1">
                                <span className="inline-block px-1.5 py-0.2 rounded text-[10px] font-mono font-bold uppercase bg-primary/15 text-primary border border-primary/25">
                                  {m.command}
                                </span>
                              </div>
                            )}
                            <p className="whitespace-pre-wrap">{m.text}</p>
                          </>
                        )}
                      </div>

                      {/* Rule generated card with immediate actions + "Regenerate with this" */}
                      {m.ruleCreated && (
                        <div className="mt-2 p-2.5 rounded-lg bg-card border border-line shadow-card space-y-2 w-full text-left">
                          <div className="flex items-center gap-1.5 text-11 font-semibold text-text">
                            <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
                            Active Lesson:
                          </div>
                          <p className="text-11 text-text-2 italic">&ldquo;{m.ruleCreated}&rdquo;</p>
                          {m.appliedNotes && m.appliedNotes.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {m.appliedNotes.map((note, ni) => (
                                <span
                                  key={ni}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-500 text-[10px] font-medium"
                                >
                                  <Check className="w-2.5 h-2.5" />
                                  {note}
                                </span>
                              ))}
                            </div>
                          )}
                          {onRegenerateWithLessons && (
                            <button
                              type="button"
                              onClick={() => {
                                toast.info("Regenerating video moments with new lesson applied...");
                                onRegenerateWithLessons();
                              }}
                              className="w-full py-1.5 px-3 rounded-md bg-primary hover:bg-primary-hover text-white text-11 font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              Regenerate with this
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                  <div ref={messagesEndRef} />
                </div>

                {/* Clips Chat Composer */}
                <div className="p-3 border-t border-line bg-panel/80 shrink-0 relative space-y-2">
                  {/* Command Suggestions Autocomplete Popover */}
                  {showCommandMenu && (
                    <div className="absolute bottom-full mb-1.5 left-3 right-3 bg-card border border-line rounded-xl shadow-card overflow-hidden z-30 animate-in fade-in slide-in-from-bottom-2 duration-150">
                      <div className="px-3 py-1.5 bg-panel border-b border-line text-[11px] font-semibold text-text-3 flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-text">
                          <Sparkles className="w-3 h-3 text-primary" />
                          Teach Commands
                        </span>
                        <span className="font-mono text-[10px] text-text-3">Tab or click</span>
                      </div>
                      <div className="max-h-48 overflow-y-auto divide-y divide-line/30">
                        {filteredCommands.map((c) => (
                          <button
                            key={c.cmd}
                            type="button"
                            onClick={() => {
                              setInputText(`${c.cmd} `);
                              clipsInputRef.current?.focus();
                            }}
                            className="w-full text-left px-3 py-2 hover:bg-primary-soft/50 flex items-start gap-2.5 transition-colors cursor-pointer group"
                          >
                            <span className="font-mono text-11 font-semibold text-primary bg-primary/10 px-1.5 py-0.5 rounded shrink-0">
                              {c.cmd}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="text-11 font-medium text-text group-hover:text-primary">{c.title}</p>
                              <p className="text-[10px] text-text-3 truncate">{c.description}</p>
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Slash Command Quick Chips */}
                  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none select-none">
                    <span className="text-[10px] uppercase font-bold text-text-3 shrink-0 flex items-center gap-1">
                      <Sparkles className="w-2.5 h-2.5 text-primary" />
                      Commands:
                    </span>
                    {SLASH_COMMANDS.map((item) => (
                      <button
                        key={item.cmd}
                        type="button"
                        onClick={() => {
                          setInputText(`${item.cmd} `);
                          clipsInputRef.current?.focus();
                        }}
                        className="px-2 py-0.5 rounded-md text-[11px] font-mono bg-recessed hover:bg-primary-soft hover:text-primary text-text-2 border border-line transition-colors cursor-pointer shrink-0 select-none"
                        title={item.description}
                      >
                        {item.cmd}
                      </button>
                    ))}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleSubmitFeedback(inputText);
                    }}
                    className="flex items-center gap-2"
                  >
                    <input
                      ref={clipsInputRef}
                      type="text"
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Tab" && showCommandMenu && filteredCommands.length > 0) {
                          e.preventDefault();
                          setInputText(`${filteredCommands[0].cmd} `);
                        }
                      }}
                      placeholder={
                        attachedClip
                          ? "Type / for commands (/you-missed, /make-it-better)..."
                          : "Type / for commands (/style, /you-missed)..."
                      }
                      className="flex-1 h-9 px-3 text-12 bg-recessed text-text rounded-lg border-0 focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary/55"
                    />
                    <button
                      type="submit"
                      disabled={!inputText.trim() || isSubmittingFeedback}
                      className="h-9 w-9 bg-primary hover:bg-primary-hover disabled:opacity-40 text-white rounded-lg flex items-center justify-center transition-colors cursor-pointer shrink-0"
                      aria-label="Send feedback"
                    >
                      <Send className="w-3.5 h-3.5" />
                    </button>
                  </form>
                </div>
              </>
            ) : (
              /* What Catch Learned View */
              <div className="flex-1 overflow-y-auto p-4 space-y-4 min-h-0">
                {/* Learned Style & Reranker Card */}
                <div className="p-3 rounded-xl border border-line bg-panel/70 space-y-2.5 text-11 text-left">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-12 text-text">Adaptive Style Profile</span>
                    <button
                      type="button"
                      onClick={handleRetrainReranker}
                      disabled={isRetraining}
                      className="px-2 py-0.5 rounded bg-primary/15 hover:bg-primary/25 text-primary font-medium transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {isRetraining ? "Training..." : "Retrain reranker"}
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div className="p-2 rounded-lg bg-card border border-line/60">
                      <div className="text-text-3">Target length</div>
                      <div className="font-semibold text-text tabular-nums mt-0.5">
                        {learnedProfile?.preferred_duration?.mode || "~45s (medium)"}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-card border border-line/60">
                      <div className="text-text-3">ML reranker</div>
                      <div className="font-semibold text-text tabular-nums mt-0.5">
                        {learningReport?.reranker_trained
                          ? `${Math.round((learningReport.model_accuracy || 0) * 100)}% fit (${learningReport.total_interactions_labeled} labels)`
                          : `${learningReport?.total_interactions_labeled || 0}/8 labels`}
                      </div>
                    </div>
                  </div>

                  {learnedProfile?.favorite_topics?.length > 0 && (
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      <span className="text-text-3 mr-1">Boosted topics:</span>
                      {learnedProfile.favorite_topics.slice(0, 6).map((t: string) => (
                        <span key={t} className="px-1.5 py-0.5 rounded bg-recessed text-text-2 text-[10px]">
                          {t}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between">
                  <h3 className="text-12 font-semibold text-text">Active Rules & Preferences</h3>
                  <span className="text-11 text-text-3">{lessons.length} total</span>
                </div>

                {lessons.length === 0 ? (
                  <div className="p-8 text-center text-text-3 space-y-1.5">
                    <Lightbulb className="w-6 h-6 mx-auto opacity-40 text-primary" />
                    <p className="text-12">No lessons created yet.</p>
                    <p className="text-11">Chat with Catch to train it on your editing style.</p>
                  </div>
                ) : (
                  lessons.map((l) => (
                    <div
                      key={l.id}
                      className={cn(
                        "p-3 rounded-xl border transition-all space-y-2 text-12",
                        l.is_active ? "bg-card border-line shadow-card" : "bg-panel/40 border-line/50 opacity-60"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-medium text-text leading-snug">{l.rule}</p>
                        <button
                          onClick={() => handleDeleteLesson(l.id)}
                          className="text-text-3 hover:text-rose-500 transition-colors p-0.5 shrink-0 cursor-pointer"
                          title="Delete lesson"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {l.source_feedback && (
                        <p className="text-11 text-text-3 italic">
                          From: &ldquo;{l.source_feedback}&rdquo;
                        </p>
                      )}

                      <div className="flex items-center justify-between pt-1 border-t border-line/40 text-11">
                        <div className="flex items-center gap-1 text-text-2">
                          <span>Scope:</span>
                          <select
                            value={l.scope}
                            onChange={(e) => handleScopeChange(l.id, e.target.value)}
                            className="bg-recessed text-text text-11 rounded px-1.5 py-0.5 border-0 focus:outline-none cursor-pointer"
                          >
                            <option value="all">All videos</option>
                            <option value="video">This video only</option>
                            {l.category && <option value="category">Category: {l.category}</option>}
                          </select>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleToggleLesson(l.id, l.is_active)}
                          className={cn(
                            "px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer",
                            l.is_active
                              ? "bg-primary/15 text-primary"
                              : "bg-recessed text-text-3"
                          )}
                        >
                          {l.is_active ? "Enabled" : "Disabled"}
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 2: APP IDEAS (Product Feedback Composer & History) */}
        {activeTab === "ideas" && (
          <div className="flex-1 overflow-y-auto p-4 space-y-5 min-h-0 text-left">
            <form onSubmit={handleSubmitIdea} className="space-y-4">
              {/* Type selector: Idea | Bug | Confusing */}
              <div className="space-y-1.5">
                <label className="text-11 font-medium text-text-2">Feedback type</label>
                <div className="grid grid-cols-3 gap-1.5 p-1 bg-recessed rounded-lg">
                  <button
                    type="button"
                    onClick={() => setIdeaType("idea")}
                    className={cn(
                      "py-1.5 px-2 text-11 rounded-md font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer",
                      ideaType === "idea"
                        ? "bg-card text-primary font-semibold shadow-xs"
                        : "text-text-2 hover:text-text"
                    )}
                  >
                    <Lightbulb className="w-3 h-3 text-amber-500" />
                    Idea
                  </button>
                  <button
                    type="button"
                    onClick={() => setIdeaType("bug")}
                    className={cn(
                      "py-1.5 px-2 text-11 rounded-md font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer",
                      ideaType === "bug"
                        ? "bg-card text-rose-500 font-semibold shadow-xs"
                        : "text-text-2 hover:text-text"
                    )}
                  >
                    <Bug className="w-3 h-3 text-rose-500" />
                    Bug
                  </button>
                  <button
                    type="button"
                    onClick={() => setIdeaType("confusing")}
                    className={cn(
                      "py-1.5 px-2 text-11 rounded-md font-medium flex items-center justify-center gap-1 transition-colors cursor-pointer",
                      ideaType === "confusing"
                        ? "bg-card text-amber-500 font-semibold shadow-xs"
                        : "text-text-2 hover:text-text"
                    )}
                  >
                    <HelpCircle className="w-3 h-3 text-amber-500" />
                    Confusing
                  </button>
                </div>
              </div>

              {/* Honeypot field (hidden from real users) */}
              <input
                type="text"
                name="website_url_hp"
                value={honeypotValue}
                onChange={(e) => setHoneypotValue(e.target.value)}
                tabIndex={-1}
                autoComplete="off"
                style={{ display: "none" }}
                aria-hidden="true"
              />

              {/* Multiline textarea */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="idea-textarea" className="text-11 font-medium text-text-2">
                    What would make Catch better?
                  </label>
                  <span
                    className={cn(
                      "text-[10px] tabular-nums font-mono",
                      ideaText.length > 1800 ? "text-amber-500 font-bold" : "text-text-3"
                    )}
                  >
                    {ideaText.length} / 2000
                  </span>
                </div>
                <textarea
                  id="idea-textarea"
                  ref={ideasTextareaRef}
                  value={ideaText}
                  onChange={(e) => setIdeaText(e.target.value)}
                  maxLength={2000}
                  rows={4}
                  placeholder="What would make Catch better?"
                  className="w-full p-2.5 text-12 bg-recessed text-text rounded-lg border-0 resize-none focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary/55 placeholder:text-text-3"
                />
              </div>

              {/* Checkboxes: Screenshot & Diagnostics */}
              <div className="space-y-2 pt-1 border-t border-line/60">
                <label className="flex items-center gap-2 cursor-pointer text-11 text-text-2">
                  <input
                    type="checkbox"
                    checked={includeScreenshot}
                    onChange={(e) => handleToggleScreenshot(e.target.checked)}
                    className="w-3.5 h-3.5 rounded border-line text-primary focus:ring-primary"
                  />
                  <span>Include a screenshot of this window</span>
                </label>

                {/* Screenshot preview thumbnail if attached */}
                {includeScreenshot && screenshotData && (
                  <div className="relative p-1.5 bg-recessed rounded-lg border border-line flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 overflow-hidden">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={screenshotData}
                        alt="Window screenshot thumbnail"
                        className="w-16 h-10 object-cover rounded border border-line shrink-0"
                      />
                      <span className="text-[10px] text-text-3 truncate font-mono">
                        Window snapshot (auto-compressed &lt; 2 MB)
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleToggleScreenshot(false)}
                      className="p-1 text-text-3 hover:text-text hover:bg-card rounded cursor-pointer"
                      title="Remove screenshot"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="flex items-center justify-between cursor-pointer text-11 text-text-2">
                    <div className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={includeDiagnostics}
                        onChange={(e) => setIncludeDiagnostics(e.target.checked)}
                        className="w-3.5 h-3.5 rounded border-line text-primary focus:ring-primary"
                      />
                      <span>Include diagnostics</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowDiagnosticsDetails((prev) => !prev)}
                      className="text-[10px] text-primary hover:underline flex items-center gap-0.5 cursor-pointer"
                    >
                      {showDiagnosticsDetails ? "Hide details" : "View details"}
                      {showDiagnosticsDetails ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                    </button>
                  </label>

                  {showDiagnosticsDetails && (
                    <div className="p-2 rounded bg-recessed text-[10px] font-mono text-text-3 space-y-1 border border-line">
                      <p>• App Version: 1.0.0</p>
                      <p>• Platform: {diagnosticsData.platform}</p>
                      <p>• Viewport: {diagnosticsData.screen}</p>
                      <p>• Theme: {diagnosticsData.theme}</p>
                      <p className="text-[9px] text-text-3/80 italic pt-0.5 border-t border-line/40">
                        Diagnostics never include video titles, URLs, transcripts, or keys.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Optional Email field */}
              <div className="space-y-1 pt-1 border-t border-line/60">
                <label className="text-11 font-medium text-text-2">
                  Email (optional, for follow-up)
                </label>
                <input
                  type="email"
                  value={ideaEmail}
                  onChange={(e) => setIdeaEmail(e.target.value)}
                  placeholder="your.email@example.com"
                  className="w-full h-8 px-2.5 text-12 bg-recessed text-text rounded-lg border-0 focus:bg-card focus:outline-none focus:ring-2 focus:ring-primary/55 placeholder:text-text-3"
                />
              </div>

              {/* Submit button */}
              <button
                type="submit"
                disabled={!ideaText.trim() || isSubmittingIdea}
                className="w-full h-9 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-40 text-white text-12 font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send suggestion</span>
              </button>

              {/* Privacy note */}
              <p className="text-[11px] text-text-3 text-center leading-relaxed">
                Suggestions are stored locally. Feedback is used only to improve Catch and is never shared.
              </p>
            </form>

            {/* Suggestions local history list */}
            <div className="space-y-2.5 pt-4 border-t border-line">
              <div className="flex items-center justify-between">
                <h4 className="text-12 font-semibold text-text">Your suggestions</h4>
                <span className="text-11 text-text-3">{suggestions.length}</span>
              </div>

              {suggestions.length === 0 ? (
                <p className="text-11 text-text-3 italic">
                  No suggestions sent yet. Your suggestions will appear here.
                </p>
              ) : (
                <div className="space-y-2">
                  {suggestions.map((item) => (
                    <div
                      key={item.id}
                      className="p-2.5 rounded-lg bg-panel border border-line space-y-1.5 text-11 shadow-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span
                            className={cn(
                              "text-[10px] px-1.5 py-0.2 rounded font-semibold uppercase tracking-wider",
                              item.type === "bug"
                                ? "bg-rose-500/15 text-rose-500"
                                : item.type === "confusing"
                                ? "bg-amber-500/15 text-amber-500"
                                : "bg-primary/15 text-primary"
                            )}
                          >
                            {item.type}
                          </span>
                          <span
                            className={cn(
                              "text-[10px] px-1.5 py-0.2 rounded font-medium",
                              item.status === "sent"
                                ? "text-emerald-500 bg-emerald-500/10"
                                : "text-amber-500 bg-amber-500/10"
                            )}
                          >
                            {item.status === "sent" ? "Sent" : "Queued"}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteSuggestion(item.id)}
                          className="text-text-3 hover:text-rose-500 transition-colors p-0.5 cursor-pointer"
                          title="Delete suggestion"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>

                      <p className="text-text leading-snug line-clamp-3 whitespace-pre-wrap">
                        {item.text}
                      </p>

                      <div className="flex items-center justify-between text-[10px] text-text-3 pt-0.5">
                        <span>
                          {item.created_at
                            ? new Date(item.created_at).toLocaleDateString(undefined, {
                                month: "short",
                                day: "numeric",
                                hour: "2-digit",
                                minute: "2-digit",
                              })
                            : "Just now"}
                        </span>
                        {item.has_screenshot && (
                          <span className="flex items-center gap-0.5 text-primary">
                            <Camera className="w-2.5 h-2.5" />
                            Screenshot
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </aside>
    </>
  );
}
