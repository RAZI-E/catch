/**
 * Resolves the backend base URL.
 * - In desktop mode / local server: Uses the same origin (`""`) or local 127.0.0.1.
 * - In local dev: Falls back to `http://127.0.0.1:8000`.
 */
export function getBackendBaseUrl(): string {
  if (typeof window !== "undefined") {
    if (
      (window as any).catchDesktop ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1"
    ) {
      return "";
    }
    return (
      process.env.NEXT_PUBLIC_API_BASE_URL ||
      process.env.NEXT_PUBLIC_BACKEND_URL ||
      "https://catch-c7yp.onrender.com"
    );
  }
  return (
    process.env.NEXT_PUBLIC_API_BASE_URL ||
    process.env.BACKEND_URL ||
    process.env.NEXT_PUBLIC_BACKEND_URL ||
    ""
  );
}

/**
 * Retrieves the active per-launch session token if in desktop mode.
 */
export function getDesktopToken(): string | null {
  if (typeof window === "undefined") return null;
  if ((window as any).catchDesktop?.getToken) {
    return (window as any).catchDesktop.getToken();
  }
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token") || sessionStorage.getItem("catch_app_token");
    if (token) {
      sessionStorage.setItem("catch_app_token", token);
      return token;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function apiFetch(endpoint: string, options: RequestInit = {}): Promise<Response> {
  const normalizedEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const base = getBackendBaseUrl();
  const url = endpoint.startsWith("http")
    ? endpoint
    : base
      ? `${base.replace(/\/+$/, "")}${normalizedEndpoint}`
      : normalizedEndpoint;

  const headers = new Headers(options.headers || {});

  // Attach per-launch desktop token
  const desktopToken = getDesktopToken();
  if (desktopToken) {
    headers.set("X-Catch-Token", desktopToken);
  }

  // Attach SaaS session bearer token if present
  if (typeof window !== "undefined") {
    try {
      const saasToken = window.localStorage.getItem("catch_saas_token");
      if (saasToken && !headers.has("Authorization")) {
        headers.set("Authorization", `Bearer ${saasToken}`);
      }
    } catch {
      /* ignore */
    }
  }

  const finalOptions: RequestInit = {
    credentials: "include",
    ...options,
    headers,
  };

  try {
    return await fetch(url, finalOptions);
  } catch (err) {
    if (!endpoint.startsWith("http") && base) {
      return await fetch(normalizedEndpoint, finalOptions);
    }
    throw err;
  }
}

export async function safeJson<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    if (!res.ok) {
      throw new Error(`Server error (${res.status}): ${text.slice(0, 150) || res.statusText}`);
    }
    throw new Error(`Invalid JSON response from server: ${text.slice(0, 150)}`);
  }
}

export function getApiUrl(endpoint: string): string {
  if (endpoint.startsWith("http")) return endpoint;
  const base = getBackendBaseUrl();
  const normalized = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const desktopToken = getDesktopToken();

  let finalUrl = base ? `${base.replace(/\/+$/, "")}${normalized}` : normalized;
  if (desktopToken && !finalUrl.includes("token=")) {
    const sep = finalUrl.includes("?") ? "&" : "?";
    finalUrl = `${finalUrl}${sep}token=${encodeURIComponent(desktopToken)}`;
  }
  return finalUrl;
}

export async function sendFeedbackEvent(event: string, data: Record<string, any> = {}): Promise<any> {
  try {
    const res = await apiFetch("/api/feedback/event", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, data }),
    });
    if (res.ok) {
      return await safeJson(res);
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function getFeedbackProfile(): Promise<any> {
  try {
    const res = await apiFetch("/api/feedback/profile");
    if (res.ok) {
      return await safeJson(res);
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Streams a local file to the FastAPI backend using XMLHttpRequest so callers receive
 * real-time 0..100% upload progress with automatic desktop X-Catch-Token injection.
 */
export function uploadLocalFileWithProgress<T = any>(
  endpoint: string,
  file: File,
  onProgress?: (percent: number) => void
): Promise<T> {
  const normalizedEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  const base = getBackendBaseUrl();
  const url = endpoint.startsWith("http")
    ? endpoint
    : base
      ? `${base.replace(/\/+$/, "")}${normalizedEndpoint}`
      : normalizedEndpoint;

  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    const desktopToken = getDesktopToken();
    if (desktopToken) {
      xhr.setRequestHeader("X-Catch-Token", desktopToken);
    }
    if (typeof window !== "undefined") {
      try {
        const saasToken = window.localStorage.getItem("catch_saas_token");
        if (saasToken) {
          xhr.setRequestHeader("Authorization", `Bearer ${saasToken}`);
        }
      } catch {
        /* ignore */
      }
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0 && onProgress) {
        onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.onload = () => {
      const raw = xhr.responseText || "";
      let parsed: any = null;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve(parsed as T);
      } else {
        const msg = parsed?.detail || parsed?.message || `Upload failed (HTTP ${xhr.status})`;
        reject(new Error(msg));
      }
    };

    xhr.onerror = () => {
      reject(new Error("Network error while uploading video."));
    };

    xhr.send(file);
  });
}
