export type YtDlpErrorCode =
  | "JS_RUNTIME_MISSING"
  | "YOUTUBE_BLOCKED"
  | "HTTP_403_MEDIA"
  | "RATE_LIMITED"
  | "AGE_OR_PRIVATE"
  | "GEO_BLOCKED"
  | "UNAVAILABLE"
  | "UNKNOWN";

export interface UiErrorMessage {
  title: string;
  description: string;
  canRetry: boolean;
  canUpload: boolean;
  isAdminOnly?: boolean;
}

export function getYtDlpErrorMessage(errorCode?: string | null): UiErrorMessage {
  const code = (errorCode || "").trim().toUpperCase();

  switch (code) {
    case "JS_RUNTIME_MISSING":
      return {
        title: "JavaScript Runtime Missing",
        description: "The server needs a JavaScript runtime to download from YouTube.",
        canRetry: true,
        canUpload: true,
        isAdminOnly: true,
      };

    case "YOUTUBE_BLOCKED":
      return {
        title: "YouTube Blocked Download",
        description: "YouTube blocked this download. Try again later, or upload the file instead.",
        canRetry: true,
        canUpload: true,
      };

    case "RATE_LIMITED":
      return {
        title: "Rate Limit Exceeded",
        description: "Too many requests. We'll retry automatically in about a minute.",
        canRetry: true,
        canUpload: false,
      };

    case "AGE_OR_PRIVATE":
      return {
        title: "Video Restricted",
        description: "This video is private or age-restricted and cannot be accessed.",
        canRetry: false,
        canUpload: true,
      };

    case "GEO_BLOCKED":
      return {
        title: "Geo-Restricted",
        description: "This video is not available in your region.",
        canRetry: false,
        canUpload: true,
      };

    case "UNAVAILABLE":
      return {
        title: "Video Unavailable",
        description: "This video is unavailable or has been removed from YouTube.",
        canRetry: false,
        canUpload: true,
      };

    case "HTTP_403_MEDIA":
    case "UNKNOWN":
    default:
      return {
        title: "Download Unavailable",
        description: "This video couldn't be downloaded right now.",
        canRetry: true,
        canUpload: true,
      };
  }
}
