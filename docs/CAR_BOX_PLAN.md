# Car: the box product on CarPlay and Android Auto (plan, 25.12.2026)

Short plan only. Nothing here is built. The code lives in `mobile/`, which another
machine is changing now, so this change does not touch it.

## Goal

In the car, a person sees **one line per PC** ("Office PC: on", "Home PC: off") and can
**turn a PC on**. Nothing else: no picture, no keys, no restart, no turn off. A car is not
the place to watch a PC screen or to switch one off by mistake.

Same box routes as every other screen: `GET /kvm/power` for the state, `POST /kvm/power
{do: "on"}` to turn on. If the box says `KVM_POWER_UNSURE`, the car does not send
`sure: true`; it says "The box can't see whether the PC is on. Use the phone." (the yes
for that case needs a closer look than a driver can give).

## CarPlay (`mobile/ios/Yaver/`)

Today: `YaverCarPlaySceneDelegate.swift` shows one voice template for coding and opens
`yaver://car-voice-coding`, which the route guard now sends to `/pcs`. So CarPlay opens a
voice screen that leads nowhere.

Change:

1. Replace the `CPVoiceControlTemplate` with a `CPListTemplate`: one row per PC of the
   account (the same list as `mobile/app/pcs.tsx`, from `boxRecipes.ts` / `boxAccess.ts`).
   Row text: the PC name; detail: "On", "Off" or "Can't see". Refresh when the scene
   connects and every 30 seconds while it is shown, each request with a 10-second limit.
2. Tapping a row whose PC is off shows a `CPAlertTemplate` "Turn on Office PC?" with
   "Turn on" and "Cancel". Only "Turn on" sends `POST /kvm/power {do: "on"}`. A PC that
   is on gets no action on tap.
3. The data comes from JS through the existing `YaverInfo` bridge (one new method that
   returns the rows, one that turns a PC on). No new native network code: the phone
   already knows the boxes and how to reach them (direct or through the relay).
4. Entitlement: the current one is `carplay-voice-based-conversation`, which allows only
   a voice template. A list with actions needs a different CarPlay category. Apple has no
   category named for "remote control of a computer"; the nearest candidates must be
   checked with Apple before building. **This is the human decision** (see below).
5. Remove the `car-voice-coding` launch path from the scene delegate and from
   `AppDelegate` quick actions once the list works.

## Android Auto (`mobile/android/`)

Today: messaging notifications only (`res/xml/automotive_app_desc.xml` declares
`notification`, plus `YaverCarReplyReceiver`).

Change, smallest first:

1. **Notification only (no review change):** when a PC the person watches turns off or
   stops answering, post a car-visible notification "Office PC is off" with one action
   "Turn on" (a `RemoteInput`-free action). The action asks once more on the phone screen
   when the car is parked; while driving it only says "Open Yaver on your phone to turn it
   on". This fits the current messaging category.
2. **Later, a Car App Library screen:** a `ListTemplate` with the same rows as CarPlay and
   a `MessageTemplate` for the yes. Needs `androidx.car.app`, a `CarAppService`, and a
   Play category that allows it (IOT is the nearest; Google reviews it separately).

## Words

"PC", "box", "on", "off", "turn on". No "agent", "session", "KVM", "token", "runner".

## Human decisions

- Which CarPlay category to ask Apple for (the voice one cannot show a list).
- Whether Android Auto stays notification-only or goes to a Car App Library screen
  (Play review for the IOT category).
- Whether a driver may ever turn a PC on with one tap, or only when the car is parked.
