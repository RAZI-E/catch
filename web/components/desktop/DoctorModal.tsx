"use client";

import { useEffect, useState } from "react";
import { X, CheckCircle2, XCircle, AlertTriangle, Copy, Check, FileText, RefreshCw, Loader2, Wrench } from "lucide-react";
import { apiFetch, safeJson } from "@/lib/api";
import { toast } from "sonner";

interface DoctorModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DoctorModal({ isOpen, onClose }: DoctorModalProps) {
  const [loading, setLoading] = useState(true);
  const [doctorData, setDoctorData] = useState<any>(null);
  const [copied, setCopied] = useState(false);

  const fetchDoctor = async () => {
    setLoading(true);
    try {
      const res = await apiFetch("/api/system/doctor");
      const data = await safeJson(res);
      setDoctorData(data);
    } catch {
      toast.error("Failed to run doctor checks");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchDoctor();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleCopyDiagnostics = async () => {
    try {
      const res = await apiFetch("/api/system/diagnostics");
      const data = await safeJson(res);
      const text = JSON.stringify(data, null, 2);
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success("Diagnostics copied to clipboard (no secrets included)");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy diagnostics");
    }
  };

  const handleOpenLogs = () => {
    if ((window as any).catchDesktop?.openLogsFolder) {
      (window as any).catchDesktop.openLogsFolder();
    } else {
      toast.info("Logs are located in your OS application data folder.");
    }
  };

  const renderStatusBadge = (ok: boolean) => {
    if (ok) {
      return (
        <div className="flex items-center gap-1 text-emerald-400 text-11 font-medium">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Passed</span>
        </div>
      );
    }
    return (
      <div className="flex items-center gap-1 text-red-400 text-11 font-medium">
        <XCircle className="w-3.5 h-3.5" />
        <span>Failed</span>
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-in fade-in duration-150 select-none">
      <div className="relative w-full max-w-lg bg-card border border-line rounded-2xl shadow-card p-6 sm:p-7 overflow-hidden text-left space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line pb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-primary/10 border border-primary/20 flex items-center justify-center text-primary">
              <Wrench className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-16 font-semibold text-text tracking-tight">System Doctor</h3>
              <p className="text-12 text-text-muted">Pre-flight binary health and API readiness</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-text hover:bg-hover transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center space-y-3">
            <Loader2 className="w-6 h-6 text-primary animate-spin" />
            <span className="text-12 text-text-muted">Auditing system tools and connectivity...</span>
          </div>
        ) : (
          <div className="space-y-3.5">
            {/* 1. yt-dlp */}
            <div className="p-3 bg-canvas/40 border border-hairline rounded-xl flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="text-12 font-medium text-text">yt-dlp Media Downloader</div>
                <div className="text-[11px] font-mono text-text-muted truncate max-w-xs">
                  {doctorData?.ytdlp?.version || "Not found"}
                </div>
              </div>
              {renderStatusBadge(Boolean(doctorData?.ytdlp?.ok))}
            </div>

            {/* 2. ffmpeg & ffprobe */}
            <div className="p-3 bg-canvas/40 border border-hairline rounded-xl flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="text-12 font-medium text-text">FFmpeg & FFprobe Media Engine</div>
                <div className="text-[11px] font-mono text-text-muted truncate max-w-xs">
                  {doctorData?.ffmpeg?.version || "Not found"}
                </div>
              </div>
              {renderStatusBadge(Boolean(doctorData?.ffmpeg?.ok && doctorData?.ffprobe?.ok))}
            </div>

            {/* 3. JavaScript Runtime */}
            <div className="p-3 bg-canvas/40 border border-hairline rounded-xl flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="text-12 font-medium text-text">JavaScript Runtime ({doctorData?.js_runtime?.name || "Deno"})</div>
                <div className="text-[11px] font-mono text-text-muted truncate max-w-xs">
                  {doctorData?.js_runtime?.version || "Missing"}
                </div>
              </div>
              {renderStatusBadge(Boolean(doctorData?.js_runtime?.ok))}
            </div>

            {/* 4. Groq API Connection */}
            <div className="p-3 bg-canvas/40 border border-hairline rounded-xl flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="text-12 font-medium text-text">Groq AI Cloud Connectivity</div>
                <div className="text-[11px] text-text-muted">
                  {doctorData?.groq?.message || "Not configured"}
                </div>
              </div>
              {renderStatusBadge(Boolean(doctorData?.groq?.valid))}
            </div>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-between pt-3 border-t border-line">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleOpenLogs}
              className="px-3 py-1.5 rounded-lg bg-canvas hover:bg-hover border border-line text-text-secondary text-11 font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Open logs</span>
            </button>
            <button
              type="button"
              onClick={handleCopyDiagnostics}
              className="px-3 py-1.5 rounded-lg bg-canvas hover:bg-hover border border-line text-text-secondary text-11 font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span>Copy diagnostics</span>
            </button>
          </div>

          <button
            type="button"
            onClick={fetchDoctor}
            disabled={loading}
            className="px-3.5 py-1.5 rounded-lg bg-primary hover:bg-primary/90 text-white text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Re-check</span>
          </button>
        </div>
      </div>
    </div>
  );
}
