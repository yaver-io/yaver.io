import Link from "next/link";
import BootDemo from "@/components/BootDemo";
import ToneStage from "@/components/ToneStage";

// The plans are on the pivot branch until it is merged to main.
const PLANS = "https://github.com/yaver-io/yaver.io/tree/kvm-pivot/hardware/yaver-box";

const USES = [
  { title: "It will not start", text: "Open the BIOS or the boot menu, choose a USB drive, and repair it." },
  { title: "It is frozen", text: "See the real screen, not a remote desktop that froze with it. Press Ctrl+Alt+Del." },
  { title: "It has no monitor", text: "A mini PC, a server or a Mac mini in a cupboard. Your phone is the screen, keyboard and mouse." },
  { title: "It is off", text: "Turn it on, off or restart it from the app. The box presses the PC’s own power button through a small cable." },
  { title: "It is not your PC", text: "Your parents’ PC, the one in the office, all of them in one app." },
  { title: "Someone else needs it", text: "Give one person access to one PC by e-mail. Take it back at any time." },
];

const ALWAYS = [
  { title: "The internet is gone", text: "The box changes to its own SIM card by itself. The PC can use that connection too, through the second network port of the box." },
  { title: "The power is gone", text: "A battery between the wall socket and the PC keeps both running. Our goal is 24 hours for a mini PC." },
  { title: "You are far away", text: "See what is still running on the PC, open a terminal or any other program, and type." },
];

const STEPS = [
  { title: "Plug in the box", text: "The app finds it by Bluetooth and asks for your Wi-Fi password." },
  { title: "Connect the PC", text: "HDMI cable into the PC’s screen output, USB stick into any USB port." },
  { title: "Hold the button", text: "Three seconds on the stick allows this box. Now open the PC in the app." },
];

const SAFE = [
  { title: "Someone must be there once", text: "Nobody can control the PC until a person has pressed the button on the stick." },
  { title: "Lock it like a phone", text: "Hold the button on the box for two seconds. Nobody can see or control the PC until someone unlocks it at the box." },
  { title: "Nothing open to the internet", text: "The box only calls out. No public address, no open port, no router setting." },
  { title: "Code anyone can check", text: "The app, the box and the stick software are public." },
];

const FAQ = [
  { q: "Do I install something on the PC?", a: "No. The PC sees a normal screen, keyboard and mouse. That is why it works before any system has loaded." },
  { q: "Do I need a public address or a Cloudflare account?", a: "No. You need a Yaver account and Wi-Fi, or a network cable, for the box." },
  { q: "Can it switch on a PC that is off?", a: "Yes, in one of two ways: a small cable from the box to the PC’s power button, or Wake on LAN if the PC supports it. Turning it off and restarting work without either." },
  { q: "Does it work with a Mac?", a: "Yes, any computer with a screen output and a USB port. A Mac opens its start-up options by holding the power button, so that needs a hand at the Mac." },
  { q: "Is there a monthly fee?", a: "No monthly fee is planned. Video goes straight from the box to your phone, free and without a limit. When a network blocks that, it goes through our servers: 10 GB a month for 10 years is planned with every box, with extra packs for those who need more." },
  { q: "What is in the set?", a: "One set is planned: the box with its screen and SIM slot, the USB stick, the battery unit and the cables." },
  { q: "Do I need a SIM card?", a: "No. It is a backup for when your internet fails. You choose the card and its data plan." },
  { q: "Does it use AI?", a: "No. You see the screen and you press the keys. What you run on your PC is up to you." },
  { q: "Can I buy one?", a: "Not yet. The box is in development. The plans are public if you want to build one." },
];

const BAND = "mx-auto flex min-h-[78svh] max-w-5xl flex-col justify-center px-6 py-20 sm:py-28";
const H2 = "max-w-2xl text-balance text-3xl font-semibold tracking-tight sm:text-5xl";
const H3 = "text-lg font-semibold";
const P = "tone-soft mt-2 text-base leading-relaxed";

function Points({ items, cols }: { items: { title: string; text: string }[]; cols: string }) {
  return (
    <div className={`mt-12 grid gap-x-12 gap-y-9 ${cols}`}>
      {items.map((i) => <div key={i.title} className="tone-rule border-t pt-5"><h3 className={H3}>{i.title}</h3><p className={P}>{i.text}</p></div>)}
    </div>
  );
}

export default function Home() {
  return (
    <ToneStage>
      <section id="top" data-tone="paper" data-label="Yaver Box">
        <div className="mx-auto flex min-h-[calc(100svh-4rem)] max-w-5xl flex-col justify-center px-6 py-10 text-center sm:py-14">
          <h1 className="mx-auto max-w-3xl text-[2rem] font-semibold leading-[1.08] tracking-tight sm:text-6xl"><span className="block">Your PC stays up.</span> <span className="block">You stay away.</span></h1>
          <p className="tone-soft mx-auto mt-5 max-w-xl text-lg leading-relaxed">A small box next to your PC. It keeps the PC on, starts your AI tools again, and shows you the real screen on your phone, even before Windows, Linux or macOS has loaded.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link href="/download" className="tone-btn">Get the app</Link>
            <a href={PLANS} className="tone-btn-line">Build your own box</a>
          </div>
          <p className="tone-soft mt-4 text-sm">The box is in development and not on sale yet.</p>
          <div className="mt-12"><BootDemo /></div>
        </div>
      </section>

      <section id="uses" data-tone="warm" data-label="When it helps" className="scroll-mt-16">
        <div className={BAND}>
          <h2 className={H2}>For the moments when nothing else works</h2>
          <Points items={USES} cols="sm:grid-cols-2 md:grid-cols-3" />
        </div>
      </section>

      <section id="always" data-tone="ink" data-label="Without internet or power" className="scroll-mt-16">
        <div className={BAND}>
          <h2 className={H2}>Still there when the internet or the power is not</h2>
          <Points items={ALWAYS} cols="md:grid-cols-3" />
        </div>
      </section>

      <section id="setup" data-tone="paper" data-label="How it works" className="scroll-mt-16">
        <div className={BAND}>
          <h2 className={H2}>Set up like a smart plug</h2>
          <ol className="mt-12 grid gap-x-12 gap-y-9 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title}>
                <span aria-hidden className="tone-num text-6xl font-semibold tabular-nums">{i + 1}</span>
                <h3 className={`mt-3 ${H3}`}>{s.title}</h3>
                <p className={P}>{s.text}</p>
              </li>
            ))}
          </ol>
          <p className="tone-soft mt-10 max-w-2xl text-base">No Wi-Fi where the PC is? The box can open its own, and your phone joins that.</p>
        </div>
      </section>

      <section id="security" data-tone="warm" data-label="Security" className="scroll-mt-16">
        <div className={BAND}>
          <h2 className={H2}>You decide who touches your PC</h2>
          <Points items={SAFE} cols="md:grid-cols-2" />
        </div>
      </section>

      <section id="questions" data-tone="paper" data-label="Questions" className="scroll-mt-16">
        <div className={`${BAND} !max-w-3xl`}>
          <h2 className={H2}>Questions</h2>
          <div className="tone-faq mt-10">
            {FAQ.map((f) => (
              <details key={f.q} className="tone-rule border-t py-5">
                <summary className={H3}>{f.q}</summary>
                <p className={`${P} mt-3 max-w-2xl`}>{f.a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      <section id="get" data-tone="ink" data-label="Get the app">
        <div className="flex min-h-[60svh] flex-col items-center justify-center px-6 py-20 text-center">
          <h2 className="max-w-2xl text-balance text-3xl font-semibold tracking-tight sm:text-5xl">Be ready before the next black screen</h2>
          <Link href="/download" className="tone-btn mt-8">Get the app</Link>
        </div>
      </section>
    </ToneStage>
  );
}
