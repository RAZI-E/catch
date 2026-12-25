"use client";

import { Sun, Moon } from "lucide-react";
import { useAppStore } from "@/lib/store";

export function ThemeToggleMenu() {
  const { theme, setTheme } = useAppStore();
  const isLight = theme === "light";

  const handleToggle = () => {
    setTheme(isLight ? "dark" : "light");
  };

  return (
    <button
      type="button"
      onClick={handleToggle}
      title={isLight ? "Switch to Dark theme" : "Switch to Light theme"}
      aria-label={isLight ? "Switch to Dark theme" : "Switch to Light theme"}
      className="w-7 h-7 rounded-md flex items-center justify-center text-text-2 hover:text-text hover:bg-hover transition-colors cursor-pointer"
    >
      {isLight ? (
        <Moon className="w-4 h-4" strokeWidth={1.6} />
      ) : (
        <Sun className="w-4 h-4" strokeWidth={1.6} />
      )}
    </button>
  );
}
