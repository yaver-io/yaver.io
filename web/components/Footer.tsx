"use client";

import { usePathname } from "next/navigation";
import { isAppSurfacePath } from "@/lib/app-surface";

const LINKS = [
  ["Download", "/download"], ["GitHub", "https://github.com/yaver-io/yaver.io"], ["Support", "https://github.com/yaver-io/yaver.io/issues"],
  ["Privacy", "/privacy"], ["Terms", "/terms"], ["About", "/about"],
];

export default function Footer() {
  // No website footer on sign-in and account pages (mirrors Header).
  if (isAppSurfacePath(usePathname() ?? "/")) return null;
  return (
    <footer className="border-t border-surface-800 bg-surface-900">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-3 px-5 py-8 text-base text-surface-300">
        <span>&copy; {new Date().getFullYear()} SIMKAB ELEKTRIK</span>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6">
          {LINKS.map(([label, href]) => <a key={href} href={href} className="py-2 hover:text-surface-50">{label}</a>)}
        </nav>
      </div>
    </footer>
  );
}
