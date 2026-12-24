import type { Metadata } from "next";
import { Fraunces, Inter } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import ThemeProvider from "@/components/ThemeProvider";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
});

// Headlines on the front page.
const fraunces = Fraunces({
  subsets: ["latin"],
  weight: ["500", "600"],
  variable: "--font-fraunces",
});

export const metadata: Metadata = {
  title: "Yaver \u2014 Your PC, from your phone",
  description:
    "See your PC\u2019s screen on your phone and use its keyboard and mouse, even in the BIOS or when it will not start.",
  keywords: ["KVM over phone", "control PC from phone", "BIOS from phone", "headless PC", "open source KVM", "boot menu remote"],
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "48x48" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180" }],
  },
  openGraph: {
    title: "Yaver \u2014 Your PC, from your phone",
    description:
      "See your PC\u2019s screen on your phone and use its keyboard and mouse, even in the BIOS or when it will not start.",
    url: "https://yaver.io",
    siteName: "Yaver",
    type: "website",
    images: [{ url: "/og-image.png", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Yaver \u2014 Your PC, from your phone",
    description:
      "See your PC\u2019s screen on your phone and use its keyboard and mouse, even in the BIOS or when it will not start.",
    images: ["/og-image.png"],
  },
  metadataBase: new URL("https://yaver.io"),
  manifest: "/manifest.webmanifest",
  alternates: {
    canonical: "https://yaver.io",
    types: {
      "text/plain": [{ url: "/llms.txt", title: "About Yaver" }],
    },
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/*
          Apply the saved theme before React hydrates so the page doesn't
          flash the default palette first. Light gray everywhere; a saved
          "dark" counts only in the dashboard. Mirrors ThemeProvider's localStorage contract.
        */}
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                if (location.pathname.startsWith('/dashboard') && localStorage.getItem('yaver_theme') === 'dark') document.documentElement.classList.add('dark');
              } catch (e) {}
              try {
                if (new URLSearchParams(window.location.search).get('embed') === 'mobile') {
                  document.documentElement.classList.add('yaver-mobile-embed');
                }
              } catch (e) {}
            `,
          }}
        />
        <Script
          src="https://www.googletagmanager.com/gtag/js?id=G-K7JHRJKPQB"
          strategy="afterInteractive"
        />
        <Script id="gtag-init" strategy="afterInteractive">
          {`
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', 'G-K7JHRJKPQB');
          `}
        </Script>
      </head>
      <body className={`${inter.variable} ${fraunces.variable} font-sans`}>
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              "@context": "https://schema.org",
              "@type": "SoftwareApplication",
              name: "Yaver",
              applicationCategory: "UtilitiesApplication",
              operatingSystem: "iOS, Android",
              description:
                "See your PC\u2019s screen on your phone and use its keyboard and mouse, even in the BIOS or when it will not start.",
              url: "https://yaver.io",
              downloadUrl: "https://yaver.io/download",
              offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
              author: {
                "@type": "Organization",
                name: "Yaver",
                url: "https://yaver.io",
              },
            }),
          }}
        />
        <ThemeProvider>
          <div className="flex min-h-screen flex-col">
            <Header />
            <main className="flex-1">{children}</main>
            <Footer />
          </div>
        </ThemeProvider>
      </body>
    </html>
  );
}
