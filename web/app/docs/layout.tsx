import type { Metadata } from "next";
import OldGuide from "@/components/OldGuide";

export const metadata: Metadata = { robots: { index: false, follow: true } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <OldGuide>{children}</OldGuide>;
}
