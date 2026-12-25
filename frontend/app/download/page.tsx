"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Download, Monitor, Apple, ShieldAlert, Terminal, HelpCircle, ArrowLeft } from "lucide-react";

interface ReleaseAsset {
  id: "win-x64" | "mac-arm64" | "mac-x64";
  name: string;
  osName: string;
  filename: string;
  size: string;
  sha256: string | null;
  url: string | null;
}

const DEFAULT_ASSETS: ReleaseAsset[] = [
  {
    id: "win-x64",
    name: "Windows (64-bit)",
    osName: "Windows 10 / 11",
    filename: "Catch-Setup-1.0.0-x64.exe",
    size: "~86 MB",
    sha256: null,
    url: null,
  },
  {
    id: "mac-arm64",
    name: "macOS (Apple Silicon)",
    osName: "macOS 13+ (M1 / M2 / M3 / M4)",
    filename: "Catch-1.0.0-arm64.dmg",
    size: "~81 MB",
    sha256: null,
    url: null,
  },
  {
    id: "mac-x64",
    name: "macOS (Intel)",
    osName: "macOS 13+ (Intel Core)",
    filename: "Catch-1.0.0-x64.dmg",
    size: "~85 MB",
    sha256: null,
    url: null,
  },
];

const GITHUB_REPO = process.env.NEXT_PUBLIC_GITHUB_REPO || "";

export default function DownloadPage() {
  const [detectedOs, setDetectedOs] = useState<"win-x64" | "mac-arm64" | "mac-x64">("win-x64");
  const [activeTab, setActiveTab] = useState<"windows" | "macos">("windows");
  const [releases, setReleases] = useState<ReleaseAsset[]>(DEFAULT_ASSETS);
  const [releaseVersion, setReleaseVersion] = useState("1.0.0");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes("mac")) {
      setActiveTab("macos");
      setDetectedOs("mac-arm64");
    } else {
      setActiveTab("windows");
      setDetectedOs("win-x64");
    }
  }, []);

  useEffect(() => {
    if (!GITHUB_REPO) return;
    let active = true;
    fetch(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data || !Array.isArray(data.assets)) return;
        if (data.tag_name) setReleaseVersion(String(data.tag_name).replace(/^v/, ""));
        setReleases((prev) =>
          prev.map((item) => {
            const match = data.assets.find((a: any) =>
              item.id === "win-x64"
                ? /\.exe$/i.test(a.name)
                : item.id === "mac-arm64"
                ? /arm64\.dmg$/i.test(a.name)
                : /x64\.dmg$/i.test(a.name)
            );
            if (!match) return item;
            const mb = match.size ? `${(match.size / (1024 * 1024)).toFixed(1)} MB` : item.size;
            return {
              ...item,
              filename: match.name || item.filename,
              size: mb,
              sha256: match.digest ? String(match.digest).replace(/^sha256:/, "") : null,
              url: match.browser_download_url || null,
            };
          })
        );
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const primaryAsset = releases.find((r) => r.id === detectedOs) || releases[0];

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Catch",
    operatingSystem: "Windows 10, Windows 11, macOS 13+",
    applicationCategory: "MultimediaApplication",
    softwareVersion: releaseVersion,
    ...(primaryAsset.url ? { downloadUrl: primaryAsset.url } : {}),
    offers: {
      "@type": "Offer",
      price: "0",
      priceCurrency: "USD",
    },
    description: "Local desktop app that turns long YouTube videos into viral short-form clips using your own Groq API key.",
  };

  return (
    <div className="flex-1 w-full bg-canvas overflow-y-auto px-4 py-10 sm:py-16 text-text select-none">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <div className="max-w-4xl mx-auto space-y-12">
        {/* Back Link */}
        <Link href="/" className="inline-flex items-center gap-1.5 text-12 text-text-muted hover:text-text transition-colors">
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to App</span>
        </Link>

        {/* Hero Section */}
        <div className="text-center space-y-4 max-w-2xl mx-auto">
          <div className="w-14 h-14 rounded-2xl bg-panel border border-line mx-auto flex items-center justify-center shadow-md">
            <img src="/clip.png" alt="Catch icon" className="w-9 h-9 object-contain" />
          </div>

          <h1 className="text-32 sm:text-40 font-bold tracking-tight text-text">
            Download Catch for Desktop
          </h1>

          <p className="text-14 text-text-secondary leading-relaxed">
            One installer. Everything runs locally on your machine—no Python, FFmpeg, or Node setup required. Bring your own Groq key for unlimited fast processing.
          </p>

          {/* Primary CTA */}
          <div className="pt-2 flex flex-col items-center gap-2">
            {primaryAsset.url ? (
              <a
                href={primaryAsset.url}
                className="px-8 py-3.5 rounded-xl bg-primary hover:bg-primary/90 text-white font-semibold text-14 flex items-center gap-3 transition-colors shadow-lg cursor-pointer"
              >
                <Download className="w-5 h-5" />
                <span>Download for {primaryAsset.name}</span>
              </a>
            ) : (
              <div className="px-5 py-3 rounded-xl bg-panel border border-line text-12 text-text-secondary font-mono">
                Build locally with: <span className="text-text font-semibold">npm run desktop:build</span>
              </div>
            )}
            <span className="text-11 text-text-muted">
              v{releaseVersion} • {primaryAsset.size} • Local-first desktop app
            </span>
          </div>
        </div>

        {/* All Releases Table */}
        <div className="bg-panel border border-line rounded-2xl p-6 space-y-4 shadow-sm">
          <h2 className="text-16 font-semibold text-text tracking-tight">All Platforms</h2>

          <div className="divide-y divide-line">
            {releases.map((asset) => (
              <div key={asset.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-13">
                <div className="space-y-0.5">
                  <div className="font-medium text-text flex items-center gap-2">
                    {asset.id.startsWith("win") ? <Monitor className="w-4 h-4 text-primary" /> : <Apple className="w-4 h-4 text-primary" />}
                    <span>{asset.name}</span>
                    <span className="text-11 text-text-muted">({asset.osName})</span>
                  </div>
                  <div className="text-11 font-mono text-text-tertiary truncate max-w-md">
                    {asset.sha256 ? `SHA256: ${asset.sha256}` : `Artifact: ${asset.filename}`}
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  {asset.url ? (
                    <a
                      href={asset.url}
                      className="px-4 py-1.5 rounded-lg bg-canvas hover:bg-hover border border-line text-text text-12 font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Download ({asset.size})</span>
                    </a>
                  ) : (
                    <span className="px-3 py-1 rounded-lg bg-recessed text-text-muted text-11 font-mono">
                      Local build ({asset.size})
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* Mac Chip Tip */}
          <div className="p-3.5 bg-canvas/40 border border-hairline rounded-xl text-12 text-text-muted space-y-1">
            <div className="font-medium text-text-secondary flex items-center gap-1.5">
              <HelpCircle className="w-3.5 h-3.5 text-primary" />
              <span>Not sure which Mac version you need?</span>
            </div>
            <p className="leading-relaxed">
              Click the <strong> Apple menu</strong> in the top-left corner of your screen → <strong>About This Mac</strong>.
              If it says <strong>Apple M1, M2, M3, or M4</strong>, download <strong>Apple Silicon</strong>. If it lists an <strong>Intel Core</strong> processor, choose <strong>Intel</strong>.
            </p>
          </div>
        </div>

        {/* Installation Guides for Unsigned Builds */}
        <div className="space-y-6">
          <div className="space-y-1">
            <h2 className="text-20 font-semibold text-text tracking-tight">Installation Guides</h2>
            <p className="text-13 text-text-muted">
              Step-by-step instructions for Windows SmartScreen and macOS Gatekeeper
            </p>
          </div>

          {/* Honest Transparency Note */}
          <div className="p-4 bg-primary/5 border border-primary/20 rounded-2xl flex items-start gap-3 text-12 text-text-secondary leading-relaxed">
            <ShieldAlert className="w-5 h-5 text-primary shrink-0 mt-0.5" />
            <div>
              <strong className="text-text block mb-0.5">Why does a security warning appear?</strong>
              Catch is an independent open project that runs 100% locally with your own Groq API key and never transmits your media to any server. Because we do not pay for enterprise certificates ($400+/year), Windows SmartScreen and macOS Gatekeeper display a standard one-time check for new apps. When published via GitHub Releases, assets include release checksums directly from the build.
            </div>
          </div>

          {/* Platform Guide Tabs */}
          <div className="flex gap-2 border-b border-line pb-2">
            <button
              onClick={() => setActiveTab("windows")}
              className={`px-4 py-2 rounded-lg text-13 font-medium transition-colors ${
                activeTab === "windows" ? "bg-panel text-primary border border-line" : "text-text-muted hover:text-text"
              }`}
            >
              Windows 10 / 11
            </button>
            <button
              onClick={() => setActiveTab("macos")}
              className={`px-4 py-2 rounded-lg text-13 font-medium transition-colors ${
                activeTab === "macos" ? "bg-panel text-primary border border-line" : "text-text-muted hover:text-text"
              }`}
            >
              macOS
            </button>
          </div>

          {/* Windows Guide */}
          {activeTab === "windows" && (
            <div className="bg-panel border border-line rounded-2xl p-6 space-y-4">
              <h3 className="text-15 font-semibold text-text">Bypassing Windows SmartScreen</h3>
              <ol className="list-decimal list-inside space-y-2 text-13 text-text-secondary leading-relaxed">
                <li>Run <strong>Catch-Setup-1.0.0-x64.exe</strong> after downloading.</li>
                <li>When the blue <em>"Windows protected your PC"</em> dialog appears, click <strong>More info</strong>.</li>
                <li>Click the <strong>Run anyway</strong> button that appears at the bottom.</li>
                <li>Catch installs per-user in your local profile—no administrator permissions required!</li>
              </ol>
            </div>
          )}

          {/* macOS Guide */}
          {activeTab === "macos" && (
            <div className="bg-panel border border-line rounded-2xl p-6 space-y-4">
              <h3 className="text-15 font-semibold text-text">Opening on macOS (Gatekeeper)</h3>
              <ol className="list-decimal list-inside space-y-2.5 text-13 text-text-secondary leading-relaxed">
                <li>Open the downloaded <strong>.dmg</strong> file and drag <strong>Catch</strong> into your <strong>Applications</strong> folder.</li>
                <li><strong>Right-click</strong> (or Control-click) <strong>Catch.app</strong> in Finder and choose <strong>Open</strong>.</li>
                <li>On newer macOS (macOS 14 Sonoma & macOS 15 Sequoia): If blocked, open <strong>System Settings → Privacy & Security</strong>, scroll down to the <em>Security</em> section, and click <strong>Open Anyway</strong>.</li>
                <li>
                  <span className="block font-medium text-text mb-1">Terminal alternative (instant un-quarantine):</span>
                  <div className="p-2.5 bg-canvas border border-line rounded-lg font-mono text-11 text-emerald-400 flex items-center justify-between">
                    <span>xattr -cr /Applications/Catch.app</span>
                    <Terminal className="w-3.5 h-3.5 text-text-muted" />
                  </div>
                </li>
              </ol>
            </div>
          )}
        </div>

        {/* System Requirements */}
        <div className="border-t border-line pt-8 space-y-4 text-12 text-text-muted">
          <h4 className="text-13 font-medium text-text">System Requirements</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3.5 bg-panel border border-hairline rounded-xl space-y-1">
              <div className="font-medium text-text">Windows</div>
              <div>Windows 10 or 11 (64-bit). Minimum 4 GB RAM. 500 MB free disk space for binaries.</div>
            </div>
            <div className="p-3.5 bg-panel border border-hairline rounded-xl space-y-1">
              <div className="font-medium text-text">macOS</div>
              <div>macOS 13 (Ventura) or later. Apple Silicon (M1/M2/M3/M4) or Intel 64-bit processor.</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
