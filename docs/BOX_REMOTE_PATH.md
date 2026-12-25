# Box remote path: audit of today's code and proposed design

Date: 2026-12-25. Required by `PLAN_YAVER_BOX_ALL_SURFACES_2026-12-25.md` section 2a.
This is an audit and a proposal. No code was changed. Nothing was built or run; every claim comes
from reading the code. Where a doc and the code disagree, the code is stated and the doc is named.

Words: "box" is the Pi next to the PC. "Carrier" is whatever sits between app and box (our relay,
Cloudflare). "Sign-in service" is the backend that knows users, boxes and shares (Convex today).

## 0. Owner's decision (25.12.2026, after this audit)

- **No Yaver tunnel and no Yaver relay for boxes.** From outside a box is reached through a
  Cloudflare tunnel, one per box (section 5.1, option A with C in front). The relay way and the
  anonymous quick tunnel go; the quick tunnel is already off on a box (`cf_autotunnel.go`,
  reason `box_no_public_tunnel`).
- **Yaver's own Hetzner server is the coordination service:** sign-in, accounts, boxes, shares,
  grants, and the only holder of the Cloudflare provisioning token (sections 5.2, 5.6). It runs
  all the time; this is the one allowed exception to "never leave a Hetzner server running".
- Direct connection (same network, the box's own Wi-Fi) stays first choice.
- Still open: whether boxes get a Cloudflare account of their own (5.1, last bullet).

## 1. How a client reaches a box today

There are five ways. Only the first two need nothing outside the owner's network.

| Way | Code | Carries |
|---|---|---|
| Box's own Wi-Fi / same network, no internet | `desktop/agent/box_direct.go:13-17`, client `mobile/src/lib/boxDirect.ts:134-170` | request/response over plain HTTP, signed per request |
| Same network with internet | agent HTTP API, routes `desktop/agent/httpserver.go:616-648` | request/response; WebRTC picture goes peer to peer |
| Our relay, QUIC tunnel from the box | box side `desktop/agent/main.go:11346` (`runRelayTunnel`), relay side `relay/server.go:1076`; clients call `/d/{deviceId}/...` `relay/server.go:1622`, `:1932` | request/response, SSE (`:2428`), WebSocket (`:2473`) |
| Our relay, WebSocket fallback from the box | `relay/server.go:1405`, `:1621`; URL built in `desktop/agent/main.go:11322`, `:11340` | request/response only (`relay/server.go:2215`) |
| Cloudflare quick tunnel, started by the box | `desktop/agent/cf_autotunnel.go:206-269`, started in `desktop/agent/main.go:4140`, URL published by heartbeat `desktop/agent/auth.go:652` | request/response; Cloudflare says no SSE (`cf_autotunnel.go:22-24`) |
| Tailscale, if the owner has it | `desktop/agent/tailscale.go:102-123` gives `http://<tailnet address>:<port>`; it switches the quick tunnel off (`cf_autotunnel.go:101-102`) | request/response; WebRTC direct inside the tailnet |

Notes from the code:

- `desktop/agent/quic.go` is not the relay client. It is a direct QUIC server for the old task
  messages (`quic.go:81`, `:223`). The relay client lives in `main.go`. The box screens do not use
  `quic.go`.
- The quick tunnel is an anonymous `trycloudflare.com` name (`cf_autotunnel.go:47`, `:245-246`). It
  is in nobody's Cloudflare account. It points at the whole agent API on `127.0.0.1`, not only at
  the box routes.
- The quick tunnel downloads `cloudflared` from the "latest" release and runs it with no checksum
  or signature check (`cf_autotunnel.go:141-173`).

### What carries the live picture

- The picture is WebRTC video made by `desktop/agent/box_live.go:338-393`. One H.264 track, no data
  channel.
- Signalling is one HTTP request: `POST /kvm/live {offer}` returns the answer
  (`box_live.go:314-336`). It travels over whichever way the app is using: direct, relay or tunnel.
- Media goes peer to peer when the two can meet (the box offers a STUN address only,
  `box_live.go:330`). Otherwise the app's side uses Cloudflare TURN. TURN credentials are made by
  the backend from `CLOUDFLARE_TURN_KEY_ID` / `CLOUDFLARE_TURN_API_TOKEN` and live one hour
  (`backend/convex/http.ts:5616-5633`); the box fetches and passes them on
  (`box_live.go:289-312`). Relayed bytes are counted (`box_live.go:230-266`).
- Keys and mouse do not use WebRTC. They are `POST /kvm/action` on the HTTP way on every surface
  (`mobile/app/pc-rescue.tsx:377`, `web/components/box/LivePc.tsx:304`,
  `tvos/YaverTV/BoxLiveClient.swift:212`).
- The fallback picture is single JPEGs from `GET /capture/frame.jpg` on the HTTP way.
- The old product's WebRTC (`desktop/agent/remote_runtime*.go`, routes `httpserver.go:1135-1139`)
  is not used by the box screens.

## 2. Who is allowed today

### At the relay

- A box registers with its device id, the owner's session token and the owner's relay password
  (`desktop/agent/main.go:10611-10616`, `:11847`, `:11931`). The relay asks the backend
  (`relay/server.go:1154`, `:766-811`). The backend checks that the session and the password belong
  to the same user and that the device row is that user's
  (`backend/convex/userSettings.ts:1863-1895`). The relay stores the user id on the tunnel
  (`relay/server.go:1285`).
- A second registration of the same device id is refused unless it is the same user
  (`relay/server.go:1246`, `:1275`, WebSocket `:1522`, `:1542`).
- A client request to `/d/{deviceId}/` needs one of: a device signature (`:1967`), a relay cookie
  minted on an earlier allowed request (`:1985`, 15 minutes, `relay/webview_cookie.go:78`), or the
  relay password in a header or in the URL as `?__rp=` (`:1952-1955`).
- The backend allows a password only for a device of the same user
  (`userSettings.ts:1897-1911`). A device signature only for the same owner
  (`backend/convex/devices.ts:2757-2795`).
- The tunnel is looked up by exact id, and its stored owner must equal the caller
  (`relay/server.go:2138-2163`). The answer for "someone else's box" is the same text as "not
  connected".
- `/tunnels` and `/presence` need the relay admin secret (`relay/server.go:1672-1677`,
  `:1746-1753`). A user cannot list tunnels.
- A self-hosted relay without a backend has no owner scoping at all: the user id is empty and the
  owner check is skipped (`relay/server.go:667-678`, `:2154`).
- Answers are cached: 5 minutes for a password, 30 seconds for a guest ticket
  (`relay/server.go:697-701`).

### At the box

- `auth` in `desktop/agent/httpserver.go:2285-2394`. In order: a direct-way proof (`:2300`), a
  guest ticket (`:2323`), the box's own stored token (`:2329`), then any session token the backend
  says belongs to the box's owner (`:2375`, `:2384`).
- A token in the URL as `?token=` is accepted and turned into a header (`:2310-2314`).
- The owner's token opens every route of the agent, not only the box routes. The box is the old
  agent with `YAVER_BOX=1` (`desktop/agent/box_setup.go:51`).
- Direct way (`box_direct.go`): the owner's phone gives the box its public key once, while signed
  in (`:458-485`). Later both derive a session secret with X25519 (`:300`, `:251-256`). Every
  request carries a MAC over method, path, counter and body (`:376-399`), with replay protection
  (`:98-118`). Reach is limited to `/kvm/*`, the frame and a few box routes (`:63-73`). Up to 8
  phones (`:53`).
- `box_keys.go` holds keyboard layouts, not credentials.

### Sharing with a guest

- The owner invites an e-mail address, up to 20 per box (`backend/convex/boxes.ts:29-47`,
  `boxPolicy.ts:7`). Only a signed-in user with that proven address can accept (`boxes.ts:111-122`).
- A guest sees only name, owner name, device id, platform and online state of the shared box
  (`boxes.ts:103-106`). No addresses, no tunnel URL.
- To use the box the guest asks for a ticket: random, 12 hours, stored as a hash
  (`http.ts:5654-5658`, `boxes.ts:124-140`, `boxPolicy.ts:8`). The guest's own sign-in never goes
  to the box (`mobile/src/lib/boxAccess.ts:61-108`).
- The relay accepts a ticket only for `proxy` to that one device and only for `/health`,
  `/capture/frame.jpg` and `/kvm/*` (`relay/server.go:680-683`, `:184-188`, `:1956`).
- The box checks the ticket again with the backend, at most every 30 seconds
  (`desktop/agent/box_guest.go:45-68`, `boxes.ts:152-160`). It has its own shorter list of routes
  (`box_guest.go:24-35`): screen, keys, mouse, power, start a tool, run a recipe, see and stop
  programs. Not: firmware, pairing, network, phones, power setup.
- Guests always go through the relay. There is no direct way for a guest (`boxAccess.ts:61`,
  `box_direct.go:17-18`).

Tests that exist: `relay/box_ticket_test.go:10`, `:43`; `relay/mesh_tenant_test.go`;
`relay/server_collision_test.go`; `desktop/agent/box_direct_test.go`; `desktop/agent/box_test.go`;
`backend/convex/boxPolicy.test.ts` (pure rules only: e-mail, video allowance, ICE list). There is
no test of `boxes.ts` itself.

## 3. What is encrypted where today

| Leg | State | Evidence |
|---|---|---|
| App to relay | HTTPS, ended in front of the relay. The relay process speaks plain HTTP and reads every header and body. | `relay/server.go:1625-1627`, `:1650`, `:2198-2212` |
| Relay to box | QUIC with TLS; the box can pin the relay's key | `desktop/agent/relay_pinning.go:60-68` |
| App to quick tunnel | HTTPS, ended at Cloudflare. Cloudflare reads every header and body. | `cf_autotunnel.go:245-246` |
| WebRTC media | DTLS-SRTP between app and box, also through TURN | `box_live.go:339`, `:364` |
| WebRTC signalling | The offer and answer, with the DTLS fingerprints, ride the HTTP way with no protection of their own | `box_live.go:314-336` |
| Keys and mouse | Plain JSON inside the HTTP way | `httpserver.go:624` |
| Fallback JPEG | Plain inside the HTTP way | `httpserver.go:617` |
| Box's own Wi-Fi | Plain HTTP. What the phone sends is sealed with NaCl secretbox. Pictures and answers are not. | `box_direct.go:9-11`, `:401-417` |
| Tailscale | Plain HTTP inside WireGuard | `tailscale.go:102-123` |

So today a carrier that ends TLS (our relay host, Cloudflare on a quick tunnel) can read typed keys,
fallback pictures and the owner's session token. It can also swap the fingerprints in the offer and
answer and sit in the middle of the video. `CLAUDE.md` says a fully compromised relay "still can't
get in". For the HTTP way the code does not support that: the relay receives the owner's token at
registration and on every request. The same file's note that the HTTP lane "must not be described
as end-to-end encrypted" is the accurate one.

## 4. The rules of 2a against today's code

| # | Rule | Verdict | Evidence |
|---|---|---|---|
| 1 | Scoped API tokens, never on a box or in an app; a box holds only its own tunnel credential | Partly | The quick tunnel uses no token (`cf_autotunnel.go:7-8`). The TURN token is only in backend env (`http.ts:5618-5619`). But the box holds the owner's account-wide session token and relay password (`main.go:10611-10616`, `box_guest.go:113`). The same binary can put a Cloudflare account certificate on the machine (`tunnel_cf_wizard.go:73-82`) and takes a user's Cloudflare token through the agent, even in a URL (`cloudflare_dns.go:269-294`). |
| 2 | One tunnel or route per box, bound to its owner | Partly | Relay: yes, one tunnel per device id with the owner stored (`relay/server.go:1285`, `:2154`). Quick tunnel: one per box but anonymous and bound to nobody. No named tunnel exists. |
| 3 | A request reaches a box only after sign-in checked owner or share | Partly | Relay: yes (`relay/server.go:1990`, `userSettings.ts:1897-1911`, `boxes.ts:163-169`), with a 5 minute / 30 second cache. Quick tunnel, Tailscale and local network: no check in front; only the box checks. |
| 4 | No user can name, list, reach or reuse another's tunnel; a guessed box id gives nothing | Holds on the relay; partly overall | Exact match and owner check (`relay/server.go:2138-2163`); unknown and foreign ids give the same answer (`userSettings.ts:1903`); listing is admin only (`:1672`). A quick tunnel URL is public: anyone who learns it reaches the box's sign-in wall. Not in a self-hosted relay without backend (`:667-678`). No test at the backend level. |
| 5 | Removing a box or a share closes its route at once | Does not hold | Share: tickets are deleted (`boxes.ts:66-80`), but relay and box each cache a yes for 30 seconds, the box for 5 minutes if the backend is unreachable (`box_guest.go:54-56`), live video is re-checked every 20 seconds (`box_live.go:279`). Box: removal deletes its sessions and shares (`devices.ts:2173-2181`, `:2205`) but nothing tells the relay to drop the live tunnel; the owner-password check does not look at the removed mark (`userSettings.ts:1899-1905`, compare `:1583`); the box still accepts its stored token with no network (`httpserver.go:2329`, `:2368`). A quick tunnel cannot be closed by us at all. |
| 6 | Rotating a box's credential without the owner at the box | Partly | The relay password can be re-synced and the box picks up the current one before each dial (`main.go:11283`, `:11359`). But it is one password for the whole account, and the box's identity is the owner's session token. There is no per-box credential to rotate. |
| 7 | Picture and keys encrypted between app and box; the carrier only carries | Does not hold | Section 3. Media is, keys and fallback pictures are not, signalling is not protected. |
| 8 | Nothing of other projects in that scope | Not applicable yet | No Cloudflare zone, token or named tunnel is used for boxes today. The account that owns the TURN key cannot be read from code. |
| 9 | Direct connection first | Partly | Owner: direct ways exist and video tries peer to peer first (`box_direct.go`, `box_live.go:330`). Guest: relay only (`boxAccess.ts:61`). |

Smaller findings:

- Tickets and tokens travel in URLs: `boxAccess.ts:92`, `relay/server.go:1954`,
  `httpserver.go:2310-2314`. URLs end up in logs.
- The relay password is stored readable in the backend and looked up by value
  (`backend/convex/schema.ts:1381`, `userSettings.ts:1855-1858`).
- `POST /relay/validate` needs no caller identity (`http.ts:5676-5726`).
- Through a quick tunnel every request arrives from `127.0.0.1`. The "local caller" test then
  depends on the proxy adding `X-Forwarded-For` (`httpserver.go:2620-2636`).

## 5. Proposed design

### 5.1 Cloudflare shape

| Option | For | Against |
|---|---|---|
| A. One named tunnel per box | A box's credential runs only its own tunnel. Deleting the tunnel closes the route. One box cannot serve another's traffic. | One tunnel and one DNS name per box to manage. Account limits on tunnel count must be checked. |
| B. One tunnel, one route per box | Few objects | Every box would hold the same credential and could answer for any other box. Breaks "a box holds only its own tunnel credential". |
| C. Workers in front | A place to check sign-in before forwarding. Instant close by a flag. | Not a way to the box by itself; needs A or B behind it. |

Recommendation: **A with C in front.** One named tunnel per box. One Worker on the box names that
checks a signed grant before it forwards.

- Names: a zone used only for boxes. Each box gets `<random label>.<box zone>`. The label is 128
  random bits, made at provisioning, never the box id. Not listed anywhere; a guest never sees it
  before a grant is issued.
- Provisioning runs only in the sign-in service. Steps when a box is paired: create tunnel, set its
  ingress to `http://127.0.0.1:<box port>` limited to the box routes, create the DNS name, store
  `{boxId, ownerId, tunnelId, label}`, hand the box its tunnel token.
- The box gets the token sealed to its own public key (the X25519 key it already has,
  `box_setup.go:31-36`). Only that box can open it. The box stores it owner-only and runs
  `cloudflared tunnel run` with it. `cloudflared` is installed from the box image with a pinned
  version and checksum, not downloaded at run time.
- Tokens:
  - Provisioning token (sign-in service only): Cloudflare Tunnel edit, DNS edit on the box zone
    only, and write to the one key-value store the Worker reads.
  - Deploy token (owner's Mac only, used at deploy): Worker script and route on the box zone.
  - No token on a box, in an app, in the Worker, or in the repo.
  - Tunnel edit is an account permission, not a zone one. To keep other projects out of scope the
    clean answer is a Cloudflare account used only for Yaver boxes. This needs the owner's decision.
- The anonymous quick tunnel (`cf_autotunnel.go`) is switched off on boxes when this ships.

### 5.2 The check in front of a box

1. The app asks the sign-in service: `POST /box/grant {boxId, clientKey}`. `clientKey` is a fresh
   X25519 public key made by the app for this session.
2. The sign-in service checks: signed in, and owner of the box or holder of an active share. It
   answers with the box name, the box's public key, and a grant:
   `{boxId, label, userId, role: owner|guest, shareId, clientKey, issuedAt, expiresAt}` signed with
   Ed25519. Lifetime 5 minutes. The app renews while the screen is open.
3. Unknown box, someone else's box, expired share and removed box all get the same answer: 404
   with one code. Nothing tells them apart.
4. The Worker, on every request to a box name: verify the grant signature with the public key,
   check time, check the grant's label equals the host name, check the box and the share are not on
   the closed list. Otherwise 404. The Worker holds only a public key, so a leaked Worker cannot
   make grants.
5. The grant goes in a header, never in a URL.

What the box checks itself, so a compromised carrier still cannot get in:

- The grant signature, with the sign-in public key that is in the box image (two keys, to allow
  rotation). Box id equals its own. Time, with a small allowance.
- The role. A guest grant passes only the list in `box_guest.go:24-35`. An owner grant passes only
  the box routes, as `boxDirectMay` does today.
- Proof that the caller holds the private half of `clientKey`: the same scheme as `box_direct.go`
  (X25519, MAC on every request, counter against replay). A carrier that copies a grant cannot use
  it without that key.
- On session open, and every 30 seconds while open, the box asks the sign-in service whether the
  grant's share is still active. If the service cannot be reached, a guest session ends after 60
  seconds, not 5 minutes.
- The box no longer accepts the owner's session token from outside. The token never crosses a
  carrier.

Honest limit: the app learns the box's public key from the sign-in service. A dishonest sign-in
service could give a wrong key. For the owner this is closed by pinning the key at pairing: it
arrives over Bluetooth next to the box. For a guest, the app remembers the key on first use and
warns on change.

### 5.3 Revocation and rotation

Share removed:
1. Sign-in deletes the share and its grants are no longer issued.
2. Sign-in writes the share id to the closed list the Worker reads. New requests fail at once.
3. Sign-in sends the box a signed "close share" message over the tunnel. The box ends live sessions
   and the video of that share.
4. If step 3 does not arrive, the box's own 30 second check ends it. Grants die within 5 minutes
   in any case.

Box removed:
1. Sign-in marks the box closed in the Worker's list.
2. Sign-in deletes the tunnel's connections, the tunnel and the DNS name.
3. Sign-in deletes the shares and the box's credential record, and marks the device removed.
4. The box, at its next contact, is told it has no owner and clears its phones and tunnel token.

Rotation without the owner at the box:
1. Sign-in rotates the tunnel's secret through the Cloudflare API.
2. Sign-in seals the new token to the box's public key and queues it.
3. The box fetches it. The box signs this request with its own device signing key, not with any
   user's token. This call does not use the tunnel, so it works when the old credential is dead.
4. The box writes the token, restarts `cloudflared`, and confirms. Sign-in then cleans up old
   connections.
5. A box that was off gets the queued token when it next starts.

This needs the box to have its own identity at the sign-in service. A signing key per device
already exists in the device row (`backend/convex/schema.ts:461-465`). The box stops holding the
owner's session token.

### 5.4 Encryption between app and box

- One session key per screen session, from X25519 between `clientKey` and the box key, bound to box
  id and both nonces, as `box_direct.go:251-256` does today.
- Every request body and every answer is sealed with it. Today only request bodies are
  (`box_direct.go:401-417`). This also fixes pictures in the clear on the box's own Wi-Fi.
- The offer and answer are sealed like any other body. The fingerprints are then authentic, so the
  DTLS-SRTP video is end to end and the carrier or TURN server cannot sit in the middle.
- Keys and mouse move to a WebRTC data channel on the same connection when video is up. When it is
  not, they go as sealed requests.
- The fallback JPEG is fetched as a sealed answer, not by a URL with a pass in it.
- Same scheme on every way: own Wi-Fi, local network, Cloudflare. One code path, one test set.
  Native surfaces need their own port (tvOS, watch, Wear); the test vectors are shared.

### 5.5 Tests to write

Each test has the three named cases and one case where the guard is switched off to show the test
fails without it.

| File | What it proves |
|---|---|
| `backend/convex/boxPolicy.ts` + `boxPolicy.test.ts` | Move the decision "may this user open this box now" into one pure function. Cases: user A with B's box id; share expired or removed; box removed; unknown id. All four give the same answer. |
| Sign-in service `signin/box_grant_test.go` (new) | Real HTTP server. `POST /box/grant`: A with B's box id gets 404; expired share 404; removed box 404; unknown id 404; bodies are byte-identical. Owner and active guest get a grant with the right role. |
| `relay/box_ticket_test.go` (while the relay stays) | A's password with B's device id; a ticket after its share is removed, within and after the cache time; a request after the device is removed. |
| `desktop/agent/box_grant_test.go` (new) | The box refuses: a grant for another box id; an expired grant; a guest grant on an owner route; a valid grant without the client key proof; a replayed request; a grant after "close share". |
| `desktop/agent/box_test.go` | A removed box clears phones, token and tunnel credential. |
| `cloudflare/box-gate/test/gate.test.ts` (new) | The Worker: no grant; bad signature; expired; label does not match host; share on the closed list; box on the closed list. All 404. |
| `mobile/src/lib/boxAccess.test.mts`, `boxDirect.test.ts` | The app never puts a grant or ticket in a URL; sealed answers open; shared test vectors match the Go side. |
| `e2e/tests/box-remote-access.spec.ts` (new) | Against a real box: A cannot open B's box; the guest's screen closes within the stated time after unshare; nothing works after box removal. Web in a desktop context, the app in a phone device context. |

### 5.6 Sign-in and accounts on Hetzner

What exists on Convex today that the box needs:

| Need | Where |
|---|---|
| E-mail + password, confirmation link, reset | `http.ts:1048`, `:1095`, `:1326`, `:1347`, `:1434`, `:1478`; hashing named at `:1041` |
| Apple | `http.ts:2099`, `:2186` |
| Google and other OAuth | web handlers under `web/app/api/auth/oauth`, then `http.ts:1684`, `:1925` |
| Sessions: validate, refresh, sign out, delete account | `http.ts:2004`, `:2029`, `:5319`, `:5341`, `:5364`; `auth.ts:591` |
| Sign-in on a box with a short code | `http.ts:6055`, `:6097` |
| Devices: register, heartbeat, list, remove, alias | `http.ts:2199`, `:2569`, `:3205`, `:3797`, `:3835`; `devices.ts:1014`, `:2142` |
| Box sharing, tickets, video allowance, TURN | `http.ts:5637-5672`; `boxes.ts`; `boxPolicy.ts`; tables `schema.ts:2439-2468` |
| Relay access checks | `http.ts:5678`, `:5736` |

Staged move:

1. Write the sign-in service: one Go program and one database. It serves the same paths and JSON as
   the rows above, so apps change only the address. The apps already have a setting for another
   control-plane address (`mobile/src/lib/backendConfig.ts:8-21`).
2. Add the new parts there only: box identity by device key, grants, tunnel provisioning,
   revocation. They are never built on Convex.
3. Copy users, password hashes, session hashes, devices and shares once. Nobody uses Yaver yet, so
   a single cut-over with a short pause is enough.
4. Release apps and box image that point at the new address. Web OAuth callbacks move with it.
5. Remove the Convex routes of the table above. Then the relay, once no box uses it.

Stays on Convex until step 4 is live: all sign-in, sessions, devices, heartbeat, `/box`, the relay
checks, TURN credentials, the relay password. Until then the relay remains the only checked way
from outside, with the gaps of section 4.

Note for the owner: `CLAUDE.md` says no Hetzner server may be left running. A sign-in service must
run all the time. Section 2a asks for it, so this needs an explicit yes and a line in `CLAUDE.md`.

### 5.7 Steps in order

| # | Step | Owner's yes |
|---|---|---|
| 1 | Pure decision function and its tests in `boxPolicy.ts`; relay and agent tests for the three cases | No |
| 2 | Relay and box: stop taking tickets and tokens from URLs; check the removed mark in the owner path | Yes: backend deploy, relay redeploy |
| 3 | Seal answers and signalling in `box_direct.go`; keys over a data channel; ports to each surface | No to build. Old apps stop working with new boxes: say so before release |
| 4 | Box identity by device key; box stops holding the owner's token | Yes: can lock the owner out of a box if pairing fails; needs a tested re-pair path first |
| 5 | Dedicated Cloudflare account or zone for boxes, tokens with the scopes of 5.1 | Yes: account, possible cost, owner creates the tokens |
| 6 | Sign-in service on Hetzner with the Convex-compatible paths | Yes: money, always-on server |
| 7 | Grants, tunnel provisioning, revocation and rotation in the sign-in service | No to build; yes before it touches the real Cloudflare account |
| 8 | Worker gate and its tests; deploy | Yes: deploy |
| 9 | Box image: pinned `cloudflared`, named tunnel, quick tunnel off | Yes: a wrong image cuts remote access; keep the own-Wi-Fi way as the way back in |
| 10 | Data move and cut-over to the sign-in service | Yes: backend change, could lock accounts out |
| 11 | End-to-end test of the three cases on a real box, every surface | No |
| 12 | Remove the relay way for boxes and the old agent routes on a box | Yes: removes a working way in |

## Not verified

- Whether an official relay is still deployed. Commit `c541593` says the shared free relay was
  removed, while `mobile/src/lib/boxAccess.ts:61` sends guests "always through our relay". Which
  relay addresses the apps receive today was not traced.
- How TLS is ended in front of the relay in production. The code only shows that the relay process
  itself serves plain HTTP and mentions a proxy in a comment.
- The owner's connection order in the phone app (direct, then relay, then tunnel) was not traced
  line by line; only the pieces named in section 1 were read.
- `desktop/agent/remote_runtime*.go` was not audited in depth. Only its routes were located.
- Whether `/box/direct/phones` enrolment can be reached with a guest ticket was checked only through
  the guest list (`box_guest.go:24-35`), not by a test run.
- All other "local caller" checks in the agent beyond `httpserver.go:2620`.
- Which Cloudflare account and scope hold today's TURN key and the web deploy token. Not visible in
  code.
- Cloudflare facts used in the design: that a tunnel secret can be rotated by API, how narrowly the
  tunnel permission can be scoped, account limits on tunnels and names, that a Worker route cannot
  be bypassed for a tunnel name, and the price of all of it. Check against Cloudflare's current
  documentation before step 5.
- Whether heartbeats and registration of a removed box are refused. The removal comment says so
  (`devices.ts:2134-2140`); the heartbeat code was not read.
- Web, tvOS, watch and Wear clients were only searched for `/kvm/live` and `/kvm/action`. Their
  credential handling was not read.
- Nothing was run. No test, build or request was executed for this document.
