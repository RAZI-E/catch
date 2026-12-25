"use client";

import { useState } from "react";
import * as Popover from "@radix-ui/react-popover";
import { Sun, Moon, Laptop, Check } from "lucide-react";
import { useAppStore, ThemeMode } from "@/lib/store";
import { cn } from "@/lib/utils";

export function ThemeToggleMenu() {
  const { theme, setTheme } = useAppStore();
  const [open, setOpen] = useState(false);

  const options: { mode: ThemeMode; label: string; icon: typeof Sun }[] = [
    { mode: "system", label: "System", icon: Laptop },
    { mode: "light", label: "Light", icon: Sun },
    { mode: "dark", label: "Dark", icon: Moon },
  ];

  const CurrentIcon = theme === "system" ? Laptop : theme === "light" ? Sun : Moon;

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          title={`Theme: ${theme.charAt(0).toUpperCase() + theme.slice(1)}`}
          aria-label="Toggle theme menu"
          className="w-7 h-7 rounded-md flex items-center justify-center text-text-2 hover:text-text hover:bg-hover transition-colors cursor-pointer"
        >
          <CurrentIcon className="w-4 h-4" strokeWidth={1.5} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          className="z-50 w-36 rounded-lg bg-card border border-line p-1 shadow-card text-text text-13 select-none animate-in fade-in-50 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95"
        >
          <div className="flex flex-col gap-0.5">
            {options.map((opt) => {
              const Icon = opt.icon;
              const isSelected = theme === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  onClick={() => {
                    setTheme(opt.mode);
                    setOpen(false);
                  }}
                  className={cn(
                    "w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-13 transition-colors text-left cursor-pointer",
                    isSelected
                      ? "text-primary font-medium bg-primary-soft/50"
                      : "text-text-2 hover:text-text hover:bg-hover"
                  )}
                >
                  <div className="flex items-center gap-2">
                    <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.5} />
                    <span>{opt.label}</span>
                  </div>
                  {isSelected && (
                    <Check className="w-3.5 h-3.5 text-primary shrink-0" strokeWidth={2} />
                  )}
                </button>
              );
            })}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
