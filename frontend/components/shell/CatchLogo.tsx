import React from "react";

interface CatchLogoProps {
  className?: string;
  size?: number;
}

export function CatchLogo({ className = "text-text", size = 22 }: CatchLogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      {/* 5 rounded square marks forming Catch brand mark */}
      <rect x="1" y="1" width="6.5" height="6.5" rx="1.5" fill="currentColor" />
      <rect x="16.5" y="1" width="6.5" height="6.5" rx="1.5" fill="currentColor" />
      <rect x="8.75" y="8.75" width="6.5" height="6.5" rx="1.5" fill="currentColor" />
      <rect x="1" y="16.5" width="6.5" height="6.5" rx="1.5" fill="currentColor" />
      <rect x="16.5" y="16.5" width="6.5" height="6.5" rx="1.5" fill="currentColor" />
    </svg>
  );
}
