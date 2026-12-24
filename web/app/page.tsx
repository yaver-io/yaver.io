import Link from "next/link";

// The plans are on the pivot branch until it is merged to main.
const PLANS = "https://github.com/yaver-io/yaver.io/tree/kvm-pivot/hardware/yaver-box";

/** The box, the PC's screen and the phone. Drawn, because there is no product photo yet. */
function Scene() {
  return (
    <svg viewBox="0 0 980 400" role="img" aria-label="A monitor showing a boot menu, the Yaver Box beside it, and a phone showing the same menu" className="mx-auto block w-full max-w-5xl overflow-visible">
      <defs>
        <linearGradient id="case" x2="0" y2="1"><stop stopColor="#e9ebef" /><stop offset="1" stopColor="#b4b9c3" /></linearGradient>
      </defs>
      <rect x="-2000" y="330" width="5000" height="72" className="fill-surface-850" />
      <path d="M300 270h70l14 66h-98z" className="fill-surface-600" />
      <rect x="100" y="24" width="470" height="262" rx="16" fill="#4b505a" />
      <rect x="112" y="36" width="446" height="238" rx="7" fill="#1a1c1f" />
      <g fill="#e8eaee" fontFamily="Menlo, monospace" fontSize="18">
        <text x="144" y="86">Please select boot device:</text>
        <rect x="138" y="108" width="260" height="28" fill="#3d5afe" />
        <text x="148" y="128" fill="#fff">USB drive</text>
        <text x="148" y="164">Ubuntu</text>
        <text x="148" y="194">Windows Boot Manager</text>
        <text x="144" y="244" fontSize="14">↑↓ to move, Enter to select</text>
      </g>
      <path d="M560 250c60 0 40 76 96 76" fill="none" stroke="#6b717d" strokeWidth="7" />
      <rect x="630" y="272" width="150" height="70" rx="20" fill="#878d99" />
      <rect x="630" y="264" width="150" height="70" rx="20" fill="url(#case)" />
      <rect x="667" y="273" width="76" height="50" rx="6" fill="#1a1c1f" />
      <rect x="667" y="273" width="76" height="14" rx="6" fill="#3d5afe" />
      <rect x="674" y="294" width="34" height="5" fill="#8fb0ff" /><rect x="674" y="305" width="52" height="5" fill="#fff" />
      <rect x="780" y="286" width="5" height="26" rx="2.5" fill="#1a1c1f" />
      <rect x="812" y="102" width="122" height="246" rx="22" fill="#4b505a" />
      <rect x="818" y="108" width="110" height="234" rx="17" fill="#1a1c1f" />
      <rect x="818" y="140" width="110" height="66" fill="#2b3040" />
      <rect x="826" y="156" width="58" height="9" fill="#3d5afe" />
      <rect x="826" y="171" width="42" height="5" fill="#8fa2ff" />
      <rect x="826" y="182" width="66" height="5" fill="#8fa2ff" />
      <g fill="#3a3e46">
        <rect x="859" y="222" width="28" height="24" rx="7" /><rect x="827" y="250" width="28" height="24" rx="7" />
        <rect x="891" y="250" width="28" height="24" rx="7" /><rect x="859" y="278" width="28" height="24" rx="7" />
      </g>
      <rect x="859" y="250" width="28" height="24" rx="7" fill="#3d5afe" />
    </svg>
  );
}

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

export default function Home() {
  return (
    <div className="bg-surface-900 text-surface-50">
      <section className="overflow-hidden bg-surface-950">
        <div className="mx-auto max-w-6xl px-5 pt-16 text-center sm:pt-24">
          <h1 className="mx-auto max-w-3xl text-balance text-4xl font-bold leading-[1.05] tracking-tight sm:text-6xl">Your PC won’t start. <span className="text-brand dark:text-[#8fa2ff]">Your phone can fix it.</span></h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg leading-relaxed text-surface-300">Yaver Box shows your PC’s screen on your phone and works as its keyboard and mouse, before Windows, Linux or macOS has even loaded.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <Link href="/download" className="rounded-full bg-brand px-7 py-3.5 text-base font-semibold text-brand-fg hover:opacity-90 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand">Get the app</Link>
            <a href={PLANS} className="rounded-full border-2 border-surface-600 px-7 py-3 text-base font-semibold hover:bg-surface-850 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand">Build your own box</a>
          </div>
          <p className="mt-4 text-base text-surface-300">The box is in development and not on sale yet.</p>
          <div className="mt-8"><Scene /></div>
        </div>
      </section>

      <section className="mx-auto max-w-6xl px-5 py-16 sm:py-24">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">For the moments when nothing else works</h2>
        <div className="mt-10 grid gap-10 sm:grid-cols-2 md:grid-cols-3">
          {USES.map((u) => <div key={u.title}><h3 className="text-xl font-semibold">{u.title}</h3><p className="mt-2 text-lg leading-relaxed text-surface-300">{u.text}</p></div>)}
        </div>
      </section>

      <section id="always" className="bg-surface-850">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:py-24">
          <h2 className="max-w-3xl text-balance text-3xl font-bold tracking-tight sm:text-4xl">Still there when the internet or the power is not</h2>
          <div className="mt-10 grid gap-10 md:grid-cols-3">
            {ALWAYS.map((a) => <div key={a.title}><h3 className="text-xl font-semibold">{a.title}</h3><p className="mt-2 text-lg leading-relaxed text-surface-300">{a.text}</p></div>)}
          </div>
        </div>
      </section>

      <section id="setup" className="bg-surface-950">
        <div className="mx-auto max-w-6xl px-5 py-16 sm:py-24">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Set up like a smart plug</h2>
          <ol className="mt-10 grid gap-5 md:grid-cols-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="rounded-3xl bg-surface-900 p-7">
                <span aria-hidden className="flex h-11 w-11 items-center justify-center rounded-full bg-brand text-lg font-bold text-brand-fg">{i + 1}</span>
                <h3 className="mt-5 text-xl font-semibold">{s.title}</h3>
                <p className="mt-2 text-lg leading-relaxed text-surface-300">{s.text}</p>
              </li>
            ))}
          </ol>
          <p className="mt-8 max-w-2xl text-lg text-surface-300">No Wi-Fi where the PC is? The box can open its own, and your phone joins that.</p>
        </div>
      </section>

      <section id="security" className="mx-auto max-w-6xl px-5 py-16 sm:py-24">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">You decide who touches your PC</h2>
        <div className="mt-10 grid gap-x-14 gap-y-9 md:grid-cols-2">
          {SAFE.map((s) => <div key={s.title}><h3 className="text-xl font-semibold">{s.title}</h3><p className="mt-2 text-lg leading-relaxed text-surface-300">{s.text}</p></div>)}
        </div>
      </section>

      <section id="questions" className="bg-surface-950">
        <div className="mx-auto max-w-3xl px-5 py-16 sm:py-24">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Questions</h2>
          <dl className="mt-8">
            {FAQ.map((f) => <div key={f.q} className="border-t border-surface-700 py-6"><dt className="text-xl font-semibold">{f.q}</dt><dd className="mt-2 text-lg leading-relaxed text-surface-300">{f.a}</dd></div>)}
          </dl>
        </div>
      </section>

      <section className="bg-surface-850 px-5 py-16 text-center sm:py-20">
        <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">Be ready before the next black screen</h2>
        <Link href="/download" className="mt-7 inline-block rounded-full bg-brand px-7 py-3.5 text-base font-semibold text-brand-fg hover:opacity-90 focus-visible:outline focus-visible:outline-4 focus-visible:outline-offset-2 focus-visible:outline-brand">Get the app</Link>
      </section>
    </div>
  );
}
