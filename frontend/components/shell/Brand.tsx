"use client";

import Link from "next/link";
import { CatchLogo } from "./CatchLogo";

export function Brand() {
  return (
    <Link
      href="/"
      title="Catch Studio"
      className="flex items-center gap-2 group text-left cursor-pointer select-none"
    >
      <CatchLogo
        size={22}
        className="text-text group-hover:scale-105 transition-transform shrink-0"
      />
      <span className="hidden sm:inline font-bold text-[18px] tracking-tight text-text group-hover:text-primary transition-colors leading-none">
        Catch Studio
      </span>
    </Link>
  );
}
