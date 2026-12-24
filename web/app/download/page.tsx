import type { Metadata } from "next";
import { GUI_DOWNLOADS, WINDOWS_STORE_URL } from "@/lib/versions";

export const metadata: Metadata = { title: "Download Yaver", description: "Yaver for iPhone, iPad, Android, Mac, Windows and Linux." };

const main = "inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 text-base font-semibold text-brand-fg focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2";
const more = "inline-block py-2 text-base text-surface-300 underline hover:text-surface-50";

const DESKTOP = [
  { name: "Mac", text: "Apple Silicon. Signed by Apple.", href: GUI_DOWNLOADS.macArm64, action: "Download for Mac", other: [["Intel Mac", GUI_DOWNLOADS.macX64]] },
  { name: "Windows", text: "The Store keeps it up to date.", href: WINDOWS_STORE_URL, action: "Open Microsoft Store", other: [["Installer (.exe)", GUI_DOWNLOADS.winX64]] },
  { name: "Linux", text: "Ubuntu and Debian, x64.", href: GUI_DOWNLOADS.debX64, action: "Download .deb", other: [["AppImage", GUI_DOWNLOADS.linuxX64], [".rpm", GUI_DOWNLOADS.rpmX64], ["ARM .deb", GUI_DOWNLOADS.debArm64], ["ARM AppImage", GUI_DOWNLOADS.linuxArm64], ["ARM .rpm", GUI_DOWNLOADS.rpmArm64]] },
];

export default function DownloadPage() {
  return (
    <div className="mx-auto max-w-6xl px-5 py-16 sm:py-24">
      <h1 className="text-4xl font-bold tracking-tight text-surface-50 sm:text-5xl">Get the app</h1>
      <p className="mt-5 max-w-2xl text-lg text-surface-300">Your phone is where you set up a box and control your PCs. Control of the Yaver Box arrives with the next app version.</p>
      <div className="mt-10 grid gap-5 md:grid-cols-2">
        <section className="rounded-3xl bg-surface-950 p-7">
          <h2 className="text-2xl font-semibold text-surface-50">iPhone and iPad</h2>
          <a href="https://apps.apple.com/us/app/yaver-io/id6760467669" className={`${main} mt-6`}>Open App Store</a>
        </section>
        <section className="rounded-3xl bg-surface-950 p-7">
          <h2 className="text-2xl font-semibold text-surface-50">Android</h2>
          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2">
            <a href="https://play.google.com/store/apps/details?id=io.yaver.mobile" className={main}>Open Google Play</a>
            <a href="https://download.yaver.io/latest.apk" className={more}>Download APK</a>
          </div>
        </section>
      </div>
      <h2 className="mt-16 text-3xl font-bold tracking-tight text-surface-50">On your computer</h2>
      <div className="mt-8 grid gap-10 md:grid-cols-3">
        {DESKTOP.map((d) => (
          <section key={d.name}>
            <h3 className="text-xl font-semibold text-surface-50">{d.name}</h3>
            <p className="mb-5 mt-2 text-lg text-surface-300">{d.text}</p>
            <a href={d.href} className={main}>{d.action}</a>
            <div className="mt-3 flex flex-wrap gap-x-5">{d.other.map(([label, href]) => <a key={label} href={href} className={more}>{label}</a>)}</div>
          </section>
        ))}
      </div>
    </div>
  );
}
