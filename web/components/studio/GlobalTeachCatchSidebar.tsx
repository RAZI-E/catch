"use client";

import { usePathname } from "next/navigation";
import { useAppStore } from "@/lib/store";
import { TeachCatchPanel } from "@/components/studio/TeachCatchPanel";

export function GlobalTeachCatchSidebar() {
  const pathname = usePathname();
  const { isTeachSidebarOpen, setIsTeachSidebarOpen } = useAppStore();

  // If in studio, StudioWorkspace renders its own docked sidebar
  if (pathname?.startsWith("/studio")) {
    return null;
  }

  return (
    <TeachCatchPanel
      isOpen={isTeachSidebarOpen}
      onClose={() => setIsTeachSidebarOpen(false)}
      selectedClip={null}
    />
  );
}
