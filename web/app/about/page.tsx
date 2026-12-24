import type { Metadata } from "next";
import Link from "next/link";

const canonical = "https://yaver.io/about";
const description = "Yaver makes an open-source box and app to see and control a PC from your phone, even before it starts.";

export const metadata: Metadata = {
  title: "About Yaver",
  description,
  alternates: { canonical },
  openGraph: { type: "website", url: canonical, title: "About Yaver", description },
};

const organization = {
  "@context": "https://schema.org",
  "@type": "Organization",
  "@id": "https://yaver.io/#organization",
  name: "Yaver",
  url: "https://yaver.io/",
  description,
  founder: { "@type": "Person", name: "Kıvanç Çakmak" },
  parentOrganization: { "@type": "Organization", name: "SIMKAB", url: "https://simkab.com/" },
  email: "kivanc.cakmak@simkab.com",
  sameAs: ["https://github.com/yaver-io/yaver.io"],
};

export default function AboutPage() {
  return (
    <article className="mx-auto max-w-3xl px-5 py-16 text-lg leading-relaxed text-surface-300 sm:py-24">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(organization).replace(/</g, "\\u003c") }} />
      <h1 className="text-4xl font-bold tracking-tight text-surface-50 sm:text-5xl">A PC you can always reach</h1>
      <p className="mt-6">Remote desktop apps stop working at the moment you need them most: when the PC does not start. Yaver Box sits outside the PC. It sees the screen through the HDMI cable and types like a normal keyboard, so it works in the BIOS, in the boot menu and when the system has frozen.</p>
      <p className="mt-4">The app, the box and the stick software are open source. Yaver is made by Kıvanç Çakmak at SIMKAB in Istanbul.</p>
      <h2 className="mt-12 text-2xl font-semibold text-surface-50">Contact</h2>
      <p className="mt-3"><a className="underline hover:text-surface-50" href="mailto:kivanc.cakmak@simkab.com">kivanc.cakmak@simkab.com</a></p>
      <Link href="/download" className="mt-10 inline-block rounded-full bg-brand px-7 py-3.5 text-base font-semibold text-brand-fg">Get the app</Link>
    </article>
  );
}
