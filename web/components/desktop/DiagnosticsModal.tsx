"use client";

import { useEffect, useState, useCallback } from "react";
import { X, Activity, Cpu, Database, CheckCircle2, AlertTriangle, XCircle, RefreshCw, Copy, Check, Clock } from "lucide-react";
import { apiFetch, safeJson } from "@/lib/api";
import { toast } from "sonner";

interface DiagnosticsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function DiagnosticsModal({ isOpen, onClose }: DiagnosticsModalProps) {
  const [loading, setLoading] = useState(true);
  const [logs, setLogs] = useState<any[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [healthData, setHealthData] = useState<any>(null);
  const [copied, setCopied] = useState(false);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const [logsRes, sumRes, healthRes] = await Promise.all([
        apiFetch("/api/diagnostics/logs?limit=50"),
        apiFetch("/api/diagnostics/summary"),
        apiFetch("/api/health"),
      ]);
      const logsJson = await safeJson(logsRes);
      const sumJson = await safeJson(sumRes);
      const healthJson = await safeJson(healthRes);

      setLogs(logsJson.logs || []);
      setSummary(sumJson);
      setHealthData(healthJson);
    } catch {
      toast.error("Failed to load diagnostics telemetry");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      fetchData();
      const interval = setInterval(fetchData, 4000);
      return () => clearInterval(interval);
    }
  }, [isOpen, fetchData]);

  if (!isOpen) return null;

  const rateLimits = summary?.rate_limits || healthData?.rate_limits || {};
  const metrics = summary?.metrics || {};

  const handleCopy = async () => {
    try {
      const report = {
        timestamp: new Date().toISOString(),
        health: healthData,
        summary: summary,
        recent_logs: logs.slice(0, 20),
      };
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setCopied(true);
      toast.success("Diagnostics report copied to clipboard");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Failed to copy diagnostics report");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="relative w-full max-w-4xl max-h-[85vh] flex flex-col rounded-xl bg-card border border-line shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-line bg-panel/70">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
              <Activity className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-text">Catch Diagnostics & Telemetry</h2>
                <span className="text-[10px] px-1.5 py-0.5 rounded font-mono bg-recessed text-text-secondary border border-line">
                  Ctrl+Shift+D
                </span>
              </div>
              <p className="text-xs text-text-tertiary">Real-time LLM token budgeting, error rates, and job telemetry</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={fetchData}
              disabled={loading}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text hover:bg-recessed transition-colors disabled:opacity-50"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              onClick={handleCopy}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text hover:bg-recessed transition-colors"
              title="Copy JSON report"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-500" /> : <Copy className="w-4 h-4" />}
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-text-secondary hover:text-text hover:bg-recessed transition-colors ml-1"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Top Status Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {/* Rate Budget */}
            <div className="p-4 rounded-xl bg-panel border border-line">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-text-secondary">Token Rate Limit</span>
                <span className="text-[10px] px-2 py-0.5 rounded-full font-medium bg-primary/15 text-primary uppercase">
                  {rateLimits.tier || "Free"} tier
                </span>
              </div>
              <div className="flex items-baseline gap-1 mb-1">
                <span className="text-xl font-bold font-mono text-text">
                  {rateLimits.tpm_remaining?.toLocaleString() ?? "--"}
                </span>
                <span className="text-xs text-text-tertiary font-mono">
                  / {rateLimits.tpm_limit?.toLocaleString() ?? "8,000"} TPM
                </span>
              </div>
              {rateLimits.is_rate_limited ? (
                <div className="text-xs text-amber-500 flex items-center gap-1 font-medium mt-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  Rate limited: resetting in {rateLimits.cooldown_remaining_seconds}s
                </div>
              ) : (
                <div className="text-xs text-emerald-500 flex items-center gap-1 font-medium mt-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Budget healthy
                </div>
              )}
            </div>

            {/* System Readiness */}
            <div className="p-4 rounded-xl bg-panel border border-line">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-text-secondary">Backend Readiness</span>
                <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${healthData?.ready ? "bg-emerald-500/15 text-emerald-500" : "bg-amber-500/15 text-amber-500"}`}>
                  {healthData?.ready ? "Ready" : "Starting..."}
                </span>
              </div>
              <div className="space-y-1 text-xs">
                <div className="flex items-center justify-between text-text-secondary">
                  <span className="flex items-center gap-1.5"><Database className="w-3.5 h-3.5" /> SQLite Telemetry</span>
                  <span className={healthData?.database ? "text-emerald-500 font-medium" : "text-red-500"}>
                    {healthData?.database ? "Connected" : "Error"}
                  </span>
                </div>
                <div className="flex items-center justify-between text-text-secondary">
                  <span className="flex items-center gap-1.5"><Cpu className="w-3.5 h-3.5" /> Media Binaries</span>
                  <span className={healthData?.binaries?.ffmpeg ? "text-emerald-500 font-medium" : "text-amber-500"}>
                    {healthData?.binaries?.ffmpeg ? "Available" : "Missing"}
                  </span>
                </div>
              </div>
            </div>

            {/* Performance Overview */}
            <div className="p-4 rounded-xl bg-panel border border-line">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-medium text-text-secondary">Execution Performance</span>
                <span className="text-[10px] text-text-tertiary">Session metrics</span>
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <div className="text-text-tertiary">Avg Latency</div>
                  <div className="text-base font-bold font-mono text-text">{metrics.avg_latency_ms ?? 0} ms</div>
                </div>
                <div>
                  <div className="text-text-tertiary">Error Rate</div>
                  <div className={`text-base font-bold font-mono ${(metrics.error_rate_pct || 0) > 0 ? "text-amber-500" : "text-emerald-500"}`}>
                    {metrics.error_rate_pct ?? 0}%
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Structured LLM Logs Table */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-semibold text-text flex items-center gap-2">
                <Clock className="w-4 h-4 text-primary" />
                Structured LLM Call Logs
              </h3>
              <span className="text-xs text-text-tertiary">Showing last {logs.length} calls</span>
            </div>

            <div className="border border-line rounded-xl overflow-hidden bg-panel">
              <div className="max-h-80 overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-recessed/60 text-text-secondary sticky top-0 border-b border-line">
                    <tr>
                      <th className="py-2 px-3 font-medium">Time</th>
                      <th className="py-2 px-3 font-medium">Stage</th>
                      <th className="py-2 px-3 font-medium">Model</th>
                      <th className="py-2 px-3 font-medium text-right">Tokens (P / C)</th>
                      <th className="py-2 px-3 font-medium text-right">Status</th>
                      <th className="py-2 px-3 font-medium text-right">Duration</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line font-mono">
                    {logs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-text-tertiary font-sans">
                          No LLM calls recorded in this session yet.
                        </td>
                      </tr>
                    ) : (
                      logs.map((log, i) => {
                        const isError = log.status_code >= 400 || !!log.error;
                        const is429 = log.status_code === 429;
                        return (
                          <tr key={log.id || i} className="hover:bg-card/50 transition-colors">
                            <td className="py-2 px-3 text-text-tertiary whitespace-nowrap">
                              {log.created_at ? new Date(log.created_at).toLocaleTimeString() : "--:--:--"}
                            </td>
                            <td className="py-2 px-3 text-text uppercase text-[10px] font-sans font-semibold">
                              {log.stage || "mining"}
                            </td>
                            <td className="py-2 px-3 text-text-secondary truncate max-w-[140px]" title={log.model}>
                              {log.model?.replace("openai/", "")}
                            </td>
                            <td className="py-2 px-3 text-right text-text-secondary">
                              {log.prompt_tokens} / {log.completion_tokens}
                            </td>
                            <td className="py-2 px-3 text-right">
                              <span
                                className={`inline-block px-1.5 py-0.2 rounded text-[10px] font-bold ${
                                  is429
                                    ? "bg-amber-500/20 text-amber-500"
                                    : isError
                                    ? "bg-red-500/20 text-red-500"
                                    : "bg-emerald-500/20 text-emerald-500"
                                }`}
                              >
                                {log.status_code}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-right text-text-tertiary">
                              {log.duration_ms}ms
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-6 py-3 border-t border-line bg-panel/70 text-xs text-text-tertiary">
          <span>Catch Diagnostic Monitor • Built for resilient high-throughput clip mining</span>
          <button
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-recessed text-text hover:bg-card border border-line transition-colors"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
