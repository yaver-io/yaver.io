"use client";

import { useEffect } from "react";

// The PC pages fill the window: no site header, footer or chat button.
export default function PcsLayout({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    document.body.classList.add("dashboard-mode");
    return () => document.body.classList.remove("dashboard-mode");
  }, []);
  return <>{children}</>;
}
