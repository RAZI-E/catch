"use client";

import { useEffect, useState } from "react";
import { X, FolderOpen, Trash2, HardDrive, Check, Loader2, KeyRound, Eye, EyeOff, ShieldCheck, Users } from "lucide-react";
import { apiFetch, safeJson } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { toast } from "sonner";

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SettingsModal({ isOpen, onClose }: SettingsModalProps) {
  const { audienceNiche, setAudienceNiche } = useAppStore();
  const [cacheCapGb, setCacheCapGb] = useState<number>(10);
  const [currentCacheBytes, setCurrentCacheBytes] = useState<number>(0);
  const [defaultExportDir, setDefaultExportDir] = useState<string>("");
  const [nicheInput, setNicheInput] = useState<string>(audienceNiche || "");
  const [groqKeyInput, setGroqKeyInput] = useState<string>("");
  const [groqKeyMasked, setGroqKeyMasked] = useState<string>("");
  const [hasGroqKey, setHasGroqKey] = useState<boolean>(true);
  const [ytKeyInput, setYtKeyInput] = useState<string>("");
  const [ytKeyMasked, setYtKeyMasked] = useState<string>("");
  const [hasYtKey, setHasYtKey] = useState<boolean>(false);
  const [isTestingYtKey, setIsTestingYtKey] = useState<boolean>(false);
  const [showKey, setShowKey] = useState<boolean>(false);
  const [isTestingKey, setIsTestingKey] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  useEffect(() => {
    if (!isOpen) return;

    // Load backend settings
    apiFetch("/api/settings")
      .then((res) => safeJson(res))
      .then((data) => {
        if (data.cache_cap_gb !== undefined) setCacheCapGb(data.cache_cap_gb);
        if (data.cache_size_bytes !== undefined) setCurrentCacheBytes(data.cache_size_bytes);
        if (data.default_export_dir !== undefined) setDefaultExportDir(data.default_export_dir);
        if (data.audience_niche !== undefined) setNicheInput(data.audience_niche || "");
        if (data.has_groq_key !== undefined) setHasGroqKey(Boolean(data.has_groq_key));
        if (data.groq_key_masked !== undefined) setGroqKeyMasked(data.groq_key_masked || "");
        if (data.has_youtube_api_key !== undefined) setHasYtKey(Boolean(data.has_youtube_api_key));
        if (data.youtube_api_key_masked !== undefined) setYtKeyMasked(data.youtube_api_key_masked || "");
      })
      .catch(() => {});
  }, [isOpen]);

  if (!isOpen) return null;

  const handleTestGroqKey = async () => {
    setIsTestingKey(true);
    try {
      const res = await apiFetch("/api/system/validate-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: groqKeyInput.trim() }),
      });
      const data = await safeJson(res);
      if (data?.valid) {
        toast.success(data.message || "Groq API key verified");
      } else {
        toast.error(data?.message || "Invalid Groq API key");
      }
    } catch {
      toast.error("Failed to validate Groq API key");
    } finally {
      setIsTestingKey(false);
    }
  };

  const handleTestYtKey = async () => {
    setIsTestingYtKey(true);
    try {
      const res = await apiFetch("/api/system/validate-youtube-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: ytKeyInput.trim() }),
      });
      const data = await safeJson(res);
      if (data?.valid) {
        toast.success(data.message || "YouTube Data API v3 key verified");
      } else {
        toast.error(data?.message || "Invalid YouTube API key");
      }
    } catch {
      toast.error("Failed to validate YouTube API key");
    } finally {
      setIsTestingYtKey(false);
    }
  };

  const handleSaveSettings = async () => {
    setIsSaving(true);
    try {
      const trimmedKey = groqKeyInput.trim();
      const trimmedYtKey = ytKeyInput.trim();
      if (trimmedKey && (window as any).catchDesktop?.saveGroqKey) {
        await (window as any).catchDesktop.saveGroqKey(trimmedKey);
      }

      const payload: Record<string, any> = {
        cache_cap_gb: cacheCapGb,
        default_export_dir: defaultExportDir,
        audience_niche: nicheInput.trim(),
      };
      if (trimmedKey) {
        payload.groq_key = trimmedKey;
      }
      if (trimmedYtKey) {
        payload.youtube_api_key = trimmedYtKey;
      }

      const res = await apiFetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await safeJson(res);
      setAudienceNiche(nicheInput.trim());
      if (data?.groq_key_masked) setGroqKeyMasked(data.groq_key_masked);
      if (data?.has_groq_key !== undefined) setHasGroqKey(Boolean(data.has_groq_key));
      if (data?.youtube_api_key_masked) setYtKeyMasked(data.youtube_api_key_masked);
      if (data?.has_youtube_api_key !== undefined) setHasYtKey(Boolean(data.has_youtube_api_key));
      setGroqKeyInput("");
      setYtKeyInput("");

      toast.success("Settings saved");
      onClose();
    } catch {
      toast.error("Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleClearCache = async () => {
    setIsClearing(true);
    try {
      const res = await apiFetch("/api/cache/clear", { method: "POST" });
      const data = await safeJson(res);
      const freedMb = Math.round((data.freed_bytes || 0) / (1024 * 1024));
      setCurrentCacheBytes(0);
      toast.success(`Cleared ${freedMb} MB of cached media`);
    } catch {
      toast.error("Failed to clear cache");
    } finally {
      setIsClearing(false);
    }
  };

  const handleOpenDataFolder = () => {
    if ((window as any).catchDesktop?.openDataFolder) {
      (window as any).catchDesktop.openDataFolder();
    } else {
      toast.info("Data folder is in your OS Application Support directory");
    }
  };

  const handleSelectExportFolder = async () => {
    if ((window as any).catchDesktop?.selectFolder) {
      const folder = await (window as any).catchDesktop.selectFolder();
      if (folder) {
        setDefaultExportDir(folder);
      }
    }
  };

  const cacheSizeMb = Math.round(currentCacheBytes / (1024 * 1024));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-md p-4 animate-in fade-in duration-150 select-none">
      <div className="relative w-full max-w-lg bg-card border border-line rounded-2xl shadow-card p-6 sm:p-7 overflow-hidden text-left space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line pb-4">
          <div>
            <h3 className="text-16 font-semibold text-text tracking-tight">Settings</h3>
            <p className="text-12 text-text-muted">Storage, exports, and API configuration</p>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-text hover:bg-hover transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 1. Storage & Cache Cap */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-13 font-medium text-text">
              <HardDrive className="w-4 h-4 text-primary" />
              <span>Media Cache Size Cap</span>
            </div>
            <span className="text-12 font-mono text-text-secondary">
              {cacheCapGb} GB cap ({cacheSizeMb} MB used)
            </span>
          </div>

          <input
            type="range"
            min="2"
            max="50"
            step="1"
            value={cacheCapGb}
            onChange={(e) => setCacheCapGb(Number(e.target.value))}
            className="w-full accent-primary cursor-pointer"
          />

          <div className="flex items-center justify-between text-11 text-text-muted pt-1">
            <span>Older media files automatically clean up when exceeding cap.</span>
            <button
              type="button"
              onClick={handleClearCache}
              disabled={isClearing}
              className="px-2.5 py-1 rounded-md bg-canvas hover:bg-hover border border-line text-text-secondary text-11 font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isClearing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Trash2 className="w-3 h-3 text-red-400" />}
              <span>Clear cache</span>
            </button>
          </div>
        </div>

        {/* 2. Target Audience / Niche */}
        <div className="space-y-2 pt-2 border-t border-hairline">
          <div className="flex items-center gap-2 text-13 font-medium text-text">
            <Users className="w-4 h-4 text-primary" />
            <span>Target Audience / Niche Avatar</span>
          </div>
          <input
            type="text"
            value={nicheInput}
            onChange={(e) => setNicheInput(e.target.value)}
            placeholder="Optional (e.g. video editors, SaaS founders, gym beginners)"
            className="w-full h-9 px-3 rounded-lg bg-canvas border border-line text-12 text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
          <p className="text-11 text-text-muted">
            Locks clip selection & judging to your core viewer avatar. Auto-inferred from video title when empty.
          </p>
        </div>

        {/* 3. Folders */}
        <div className="space-y-3 pt-2 border-t border-hairline">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-13 font-medium text-text">Data & Exports</h4>
              <p className="text-11 text-text-muted">Where Catch stores jobs and downloads</p>
            </div>
            <button
              type="button"
              onClick={handleOpenDataFolder}
              className="px-3 py-1.5 rounded-lg bg-canvas hover:bg-hover border border-line text-text-secondary text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Open data folder</span>
            </button>
          </div>

          {defaultExportDir && (
            <div className="flex items-center justify-between p-2.5 bg-canvas/40 border border-hairline rounded-lg text-11">
              <span className="font-mono text-text-secondary truncate max-w-xs">{defaultExportDir}</span>
              <button
                type="button"
                onClick={handleSelectExportFolder}
                className="text-primary hover:underline font-medium cursor-pointer"
              >
                Change
              </button>
            </div>
          )}
        </div>

        {/* 3. Groq API Key Configuration */}
        <div className="space-y-3 pt-2 border-t border-hairline">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-13 font-medium text-text">
              <KeyRound className="w-4 h-4 text-primary" />
              <span>Groq API Key</span>
            </div>
            <span
              className={`text-11 font-medium px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                hasGroqKey
                  ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20"
                  : "text-amber-400 bg-amber-500/10 border-amber-500/20"
              }`}
            >
              <ShieldCheck className="w-3 h-3" />
              {hasGroqKey ? (groqKeyMasked || "Active") : "Not configured"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <input
                type={showKey ? "text" : "password"}
                value={groqKeyInput}
                onChange={(e) => setGroqKeyInput(e.target.value)}
                placeholder={hasGroqKey ? "Enter new gsk_... key to override" : "Paste your gsk_... Groq API key"}
                className="w-full h-9 pl-3 pr-9 rounded-lg bg-canvas border border-line text-12 text-text font-mono placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary/50"
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => !prev)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text cursor-pointer"
                title={showKey ? "Hide key" : "Show key"}
              >
                {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>

            <button
              type="button"
              onClick={handleTestGroqKey}
              disabled={isTestingKey}
              className="h-9 px-3 rounded-lg bg-canvas hover:bg-hover border border-line text-text-secondary text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            >
              {isTestingKey && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>Test key</span>
            </button>
          </div>

          <p className="text-11 text-text-muted leading-relaxed">
            Built-in default key is active automatically. Paste a different key above anytime to switch accounts.
          </p>
        </div>

        {/* 4. Official YouTube Data API v3 Key */}
        <div className="space-y-3 pt-2 border-t border-hairline">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-13 font-medium text-text">
              <KeyRound className="w-4 h-4 text-primary" />
              <span>YouTube Data API v3 Key</span>
            </div>
            <span
              className={`text-11 font-medium px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                hasYtKey
                  ? "text-emerald-400 bg-emerald-500/10 border-emerald-500/20"
                  : "text-text-muted bg-canvas border-hairline"
              }`}
            >
              <ShieldCheck className="w-3 h-3" />
              {hasYtKey ? (ytKeyMasked || "Active") : "Optional"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="password"
              value={ytKeyInput}
              onChange={(e) => setYtKeyInput(e.target.value)}
              placeholder={hasYtKey ? "Enter new AIza... key to update" : "Paste your AIza... YouTube Data API v3 key"}
              className="flex-1 h-9 px-3 rounded-lg bg-canvas border border-line text-12 text-text font-mono placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
            <button
              type="button"
              onClick={handleTestYtKey}
              disabled={isTestingYtKey}
              className="h-9 px-3 rounded-lg bg-canvas hover:bg-hover border border-line text-text-secondary text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
            >
              {isTestingYtKey && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>Test key</span>
            </button>
          </div>

          <p className="text-11 text-text-muted leading-relaxed">
            Uses YouTube&apos;s official free API (10,000 units/day) to fetch video titles, channels, durations, and thumbnails without bot blocks. Note: the Data API does not download raw video files—use Upload Videos or Import Folder for full clipping &amp; export.
          </p>
        </div>

        {/* Footer Actions */}
        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-line">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-canvas hover:bg-hover text-text-secondary text-12 font-medium transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleSaveSettings}
            disabled={isSaving}
            className="px-4 py-2 rounded-xl bg-primary hover:bg-primary/90 text-white text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 shadow-xs"
          >
            {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
            <span>Save Settings</span>
          </button>
        </div>
      </div>
    </div>
  );
}
