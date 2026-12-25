import type { NextConfig } from "next";
import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";

if (process.env.NODE_ENV === "development") {
  initOpenNextCloudflareForDev();
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Don't 308 `/foo/` → `/foo`. Cloudflare/Next.js's default trailing-
  // slash strip breaks the iframe bundle path because the
  // `<base href="/dev/web-bundle/">` and the URL-rebase scripts on
  // both relay and agent sides assume the trailing slash stays put.
  // Stripping it sends pathname into a state expo-router can't match
  // and the iframe renders blank/unmatched-route instead of the app.
  skipTrailingSlashRedirect: true,
  // Short, speakable aliases that jump straight to the AI-facing
  // install guide. Lets a non-developer tell their coding agent
  // "go to yaver.io/for-agents" or "yaver.io/setup" without having
  // to remember the .txt suffix.
  async redirects() {
    return [
      { source: "/for-agents", destination: "/llms.txt", permanent: true },
      { source: "/setup", destination: "/llms.txt", permanent: true },
      { source: "/ai", destination: "/llms.txt", permanent: true },
      // Yaver is free; the pricing page is retired (temporary so it can return).
      { source: "/pricing", destination: "/", permanent: false },
      // An old page about coding agents; Yaver is about reaching your PC now.
      { source: "/remote-ai-coding-agent", destination: "/", permanent: true },
      // Marketing of the old coding product. Temporary, the pages are still in the repo.
      ...["/blog", "/apps", "/games", "/integrations"].map((source) => ({ source, destination: "/", permanent: false })),
      // Pages of the old coding product (a cloud machine sold as "a Yaver box", a
      // headset workspace, coding from the browser). Temporary, the pages are still in the repo.
      ...["/launch", "/coding", "/vibing", "/studio", "/studio/:path*", "/spatial", "/spatial/:path*"].map((source) => ({ source, destination: "/", permanent: false })),
      // The sign-up survey told a buyer to install a command-line program. My PCs
      // says how to add a box from the phone app instead.
      { source: "/survey", destination: "/pcs", permanent: false },
      // The dashboard's voice settings still link to this one post.
      { source: "/blog/:slug((?!stt-tts-voice-local-byok$).*)", destination: "/", permanent: false },
    ];
  },
  // Apple App Site Association lives under /.well-known/ but the
  // dotted segment can't be a folder in app/. Rewrite the canonical
  // URL to a regular route handler that returns the JSON with the
  // application/json content-type Apple requires.
  async rewrites() {
    return [
      {
        source: "/.well-known/apple-app-site-association",
        destination: "/api/apple-app-site-association",
      },
    ];
  },
};

export default nextConfig;
