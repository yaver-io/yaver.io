import Link from "next/link";

/** Shown above the guides of the old coding product. */
export default function OldGuide({ children }: { children: React.ReactNode }) {
  return (
    <>
      <p className="border-b border-surface-800 bg-surface-950 px-5 py-4 text-center text-base text-surface-200">
        This guide is for an earlier version of Yaver. <Link href="/" className="underline">See what Yaver is now</Link>
      </p>
      {children}
    </>
  );
}
