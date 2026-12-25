import React from "react";

export function InfinityArrowIcon({
  className = "w-[18px] h-[18px]",
  strokeWidth = 2,
  flipHorizontal = true,
}: {
  className?: string;
  strokeWidth?: number;
  flipHorizontal?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <g transform={flipHorizontal ? "translate(24, 0) scale(-1, 1)" : undefined}>
        {/* Continuous infinity curve with directional loop flow */}
        <path d="M12 12c-2-2.67-4-4-6-4a4 4 0 1 0 0 8c2 0 4-1.33 6-4 2 2.67 4 4 6 4a4 4 0 0 0 3.6-2.5" />
        <path d="M12 12c2-2.67 4-4 6-4a4 4 0 0 1 3.6 2.2" />
        {/* Directional arrowhead indicating infinite looping */}
        <polyline points="18.5 5.5 21.8 8 18.5 10.5" />
      </g>
    </svg>
  );
}


