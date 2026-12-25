# User isolation audit: backend and relay

Date: 2026-12-25. Order: one user must not reach another user's data.
Builds on `docs/BOX_REMOTE_PATH.md` (sections 2 to 4); nothing there is repeated.
Scope read: all 287 routes in `backend/convex/http.ts`, all 201 public Convex functions, the relay
(`relay/*.go`), and the three Cloudflare Workers from git (`access-channel/`, `gateway/`, `download/`).
Scope changed: `backend/convex/` and `relay/` only. Nothing was deployed.
Round two (same day) changed `backend/convex/` only: F17 to F26. It moved `http.ts` lines after 866
down by 15 to 70; sections 2 and F1 to F16 keep the round-one numbers, F17 on use the new ones.
**Read section 6 before any backend deploy: two settings now close a door when they are missing.**

Words: "caller" is the signed-in user of the request. "Foreign" means a row of another user.
Line numbers are those of the tree after the fixes.

## 1. How the caller is decided

- HTTP routes hash the bearer and look the session up (`http.ts:746`, `auth.ts:591`).
- Public Convex functions take the session's hash as `tokenHash` and do the same lookup.
- Ten older files use `resolveUser` (`agentSync.ts:342`), which needs a Convex identity. No auth
  config exists in `backend/convex`, so these functions refuse every call today.
- A session has a scope: full, or narrow (box/machine, TV, watch, headset). `requireFullScope`
  (`http.ts:816`) guards money and account routes.

## 2. What was checked

| Family | Where | Verdict |
|---|---|---|
| Box sharing, tickets, video allowance, TURN | `http.ts:5652`, `boxes.ts`, `boxPolicy.ts` | fixed now (one answer for foreign and missing; rules moved to pure functions) |
| Relay checks at the backend | `http.ts:5693`, `:5751`, `userSettings.ts:1840`, `devices.ts:2750` | fixed now (removed box refused; only a proven relay may ask, F19) |
| Device functions (alias, tags, offline, remove, update, flight, ...) | `devices.ts`, 13 functions | fixed now (one answer for foreign and missing) |
| Device lookup by hardware id | `http.ts:2268`, `devices.ts:861` | fixed now |
| Device register | `http.ts:2200`, `devices.ts:632` | fixed now (new token keeps the caller's scope); owner check was already there |
| Heartbeat | `http.ts:2576`, `devices.ts:1183` | safe (owner checked, removed refused, addresses dropped) |
| Sign-in with a short code | `http.ts:6070` to `:6400`, `deviceCode.ts` | fixed now (approve needs a full sign-in; shown address from session; guesses limited, F18); open: rest of O6 |
| E-mail + password, reset, confirm link | `http.ts:1049` to `:1640`, `auth.ts` | fixed now (password functions made internal); open: O8 |
| Google, Apple sign-in | `web/lib/oauth.ts`, `http.ts:2100`, `auth.ts:751` | safe (both refuse an unproven address) |
| Microsoft, GitHub, GitLab sign-in | `web/lib/oauth.ts:353`, `:405`, `:422`, `auth.ts:723` | fixed now at the backend (address not trusted); web side open, O9 |
| Company OIDC sign-in | `http.ts:10826`, `admin.ts:1360` | fixed now (no take-over by address); rest open, O7 |
| Account join and merge | `auth.ts:263`, `:1084` to `:1280` | safe (needs both sessions and the second factor) |
| Server-to-server sign-in routes | `http.ts:867`, five routes | fixed now (closed when the secret is missing, F17) |
| Settings, relay password, shortcuts | `http.ts:5430` to `:5625`, `userSettings.ts` | safe across users; weak password rule, O10 |
| Metrics, events, usage, placements, snapshots, intents | `http.ts:4020` to `:5300` | safe |
| GitHub App token for a repository | `http.ts:4743` | fixed now (closed to all but the proven platform owner) |
| Push token register | `http.ts:5787`, `pushNotifications.ts:120` | open, O11 |
| Mesh | `http.ts:3326` to `:3460`, `mesh.ts` | safe for reads; nodes per user capped (F25); rest of O12 open |
| Access channel (backend and Worker) | `http.ts:3558` to `:3700`, `accessChannel.ts`, `access-channel/src` | safe (one room per account, signed token) |
| Pre-made devices (mint, claim, attest) | `http.ts:2426`, `:2511`, `provisioning.ts` | re-mint and revoke fixed now (F20); open O2 |
| Bring-your-own machine | `http.ts:7940`, `:7981` | fixed now (own, self-brought, empty row only) |
| Cloud machines, billing, subscription | `http.ts:7060` to `:8540` | safe by owner; `/machines` fixed now (hash no longer returned); one answer for foreign and missing (F23) |
| Machine-token routes | `http.ts:9461` to `:9640` | safe (token bound to its row) |
| SDK tokens, security events | `http.ts:8747` to `:8975` | weak, O14 |
| Friends ("connections") | `http.ts:8978` to `:9130` | open, O15 |
| Project files, feedback items | `http.ts:9144` to `:9440` | safe by owner; open O16 |
| Admin routes | `http.ts:10103`, `admin.ts` | fixed now (narrow token is not admin; export without secrets, F24); open O8 |
| WhatsApp | `http.ts:11080` to end, `whatsapp.ts` | safe today (signature checked); weak codes, O18 |
| Old agent sync functions | `agentSync.ts`, `companion.ts`, `gpuRentals.ts`, `tmuxSessions.ts`, `taskPackages.ts`, `byoMachines.ts` | dead today (section 1); one fixed now, rest O19 |
| Relay: register, proxy, WebSocket fallback, mesh, bus, ICE, admin | `relay/server.go`, `mesh.go`, `bus.go` | owner scoping holds; fixed now: device's own name, cache time |
| Workers | `gateway/` (answers 410 only), `download/` (public files), `access-channel/` | safe |

## 3. Fixed now

Every rule below is a pure function in `backend/convex/ownership.ts` or `boxPolicy.ts`.

| # | Was | Where | Now |
|---|---|---|---|
| F1 | Any signed-in user could name another customer's GitHub repository and get a write token for it, if the Yaver GitHub App is installed there. | `http.ts:4743` | `mayMintRepoToken`: only the proven platform owner. GitHub's error text is no longer returned. |
| F2 | A sign-in through Microsoft, GitHub, GitLab or a company OIDC server counted as proof of the reported address. Such a sign-in was joined to the existing account with that address, and could accept box invitations sent to it. | `auth.ts:692`, `:723` | `providerProvesEmail`, `mayJoinByEmail`: only Google and Apple prove an address. |
| F3 | A company OIDC server could take over any account without a password by reporting its address, and could replace the stored address of its own users. | `admin.ts:1360` | `oidcSignInTarget`: only the same issuer and subject opens an account; an address in use is refused. |
| F4 | A box, TV or watch token could call device register, or approve a short code it made itself, and receive a full sign-in for the account. | `http.ts:2247`, `:6330`, `:6206` | `inheritedScope`, `mayApproveDeviceCode`. |
| F5 | The waiting screen asks "approve sign-in from <address>?". The address came from the request, so a stranger on the same network could show the owner's address and have the owner approve a sign-in into the stranger's account. | `http.ts:6200` | Address comes from the approver's session. |
| F6 | The relay password of an owner still opened a box that was removed from the account, and a removed box could put its tunnel back. | `userSettings.ts:1861` | `relayPasswordVerdict`: unknown, foreign and removed all read `device_mismatch`. |
| F7 | A user who knew a hardware id got another user's device id and name. | `devices.ts:861` | Only the caller's own row; otherwise the same empty answer. |
| F8 | Thirteen device functions answered "Unauthorized" for a foreign device and "Device not found" for a missing one. | `devices.ts` | `ownedRow`: both answer "Device not found". |
| F9 | Unshare answered differently for a missing and a foreign share. Box rules were spread over the file. | `boxes.ts` | `ownsBox`, `guestMayOpen`, `ticketOpens`, `mayAcceptShare`, `mayEndShare`. |
| F10 | A user could write any provider server id on their own Yaver-managed machine row. Yaver later deletes that server with its own provider key. | `http.ts:7981` | `mayCompleteOwnMachine`: own, self-brought, empty row, full sign-in. |
| F11 | `changePassword` and `setOwnPassword` were public functions. A session hash alone set a new password; the current-password check lived only in the route. | `auth.ts:2706`, `:2731` | Internal; reached only through the routes. |
| F12 | A narrow token of an admin was admin. | `http.ts:10103` | Full sign-in required. |
| F13 | `/machines` returned the stored hash of each machine's own token. | `http.ts:8518` | Field removed from the answer. |
| F14 | `upsertServices` deleted every service row of a device id, whoever owned it (dead code today). | `agentSync.ts:95` | Deletes the caller's own rows only. |
| F15 | Relay: `<deviceId>.<expose domain>` reached the whole agent API with no relay check. A guest's ticket was not held to the box screens there, and nobody was asked about removed boxes. | `relay/server.go:2756` | Goes through the same door as `/d/{deviceId}/`. Names an owner registered for an own app stay public. |
| F16 | Relay trusted the backend's yes for an owner for 5 minutes. | `relay/server.go:206` | 60 seconds (guest ticket stays 30). |
| F17 | O1. With `CONVEX_INTERNAL_SECRET` missing, five routes let anyone create a session for any user. | `http.ts:867` | `serverSecretGate`: missing secret answers 503 `SERVER_SECRET_NOT_CONFIGURED`. Escape for a transition: `YAVER_ALLOW_UNSET_INTERNAL_SECRET=1`, logged as unsafe on every call. |
| F18 | O3. A pending short code could be guessed with no limit; six device-code functions were public; unknown, expired and used codes answered differently (404, 410, 409). | `deviceCode.ts:289`, `:507`, `http.ts:6316`, `:6366` | `guessBlocked`, `afterWrongGuess`, `approveCodeVerdict`, `codeIsVisible`: 5 wrong codes per account, 20 per network address, 300 for everybody, per 15 minutes, checked before the lookup; one 404 for unknown, expired and used; a code works once; no public function left in the file. Refusals are returned, not thrown, so they are counted. |
| F19 | O4. `/relay/validate` and `/relay/resolve-sig` answered anybody; the second gave the owner's user id for any device id. | `http.ts:5711` | `relayCallerGate`: only a caller with the relay secret in `X-Relay-Secret` is answered. Others get one 503 `relay_caller_unproven`, before the request is read. Escape: `YAVER_ALLOW_UNPROVEN_RELAY=1`, logged. |
| F20 | O5. Any signed-in user could overwrite the keys of, or revoke, a pre-made device nobody had claimed. | `provisioning.ts:132`, `:339` | New optional `mintedByUserId`. `mayRemintDevice`, `mayRevokeProvisioned`: maker only before the claim, owner only after. |
| F21 | Removal. A guest's ticket stayed valid up to 12 hours after the guest signed out. | `boxes.ts:137`, `:147`, `boxPolicy.ts` | New optional `boxTickets.sessionId`. `ticketSessionLives`: the ticket opens the box only while the sign-in that asked for it lives and is the guest's. |
| F22 | Removal. A token not bound to the device id survived the removal and could register the box again. | `devices.ts:666`, `http.ts` `/devices/register` | `mayReviveRemovedDevice`: only a sign-in made after the removal. Answer 410 `device_removed`. |
| F23 | O13. Machine routes told a foreign machine (403) from a missing one (404). `pauseMachine` deleted a provider server without asking whether the row is Yaver's. | `http.ts:7413`, `:7517`, `:8131`, `:8194`, `cloudMachines.ts:3247`, `cloudLifecycle.ts:1780` | `ownedRow` and one 404; `isYaverManagedMachine` before any provider call. |
| F24 | O17. Admin export returned recovery codes and the relay password. | `admin.ts:1059` | `withoutSecrets` on the user and settings rows. |
| F25 | O12, part. One user could use up the shared mesh address range. | `mesh.ts:181` | `mayAddMeshNode`: 64 nodes per user. |
| F26 | O6, part. Anyone could fill a chosen user's phone with approval requests. | `deviceCode.ts:114` | `mayHintOwner`: 3 waiting requests per named user; more are stored without the name. |

## 4. Open, by severity

O1, O3, O4, O5, O13 and O17 are fixed: F17 to F20, F23, F24. Numbers stay as they were.

**O2. High. A pre-made device hands its maker a full sign-in for the buyer.**
`provisioning.ts:418`: after the claim, whoever holds the flash-time key and claim secret gets a new
full session for the buyer on each call of `/devices/provision-attest`. Not changed: it decides what
a real box may call. Sharpened fix, in this order: (1) log for one week which routes a box calls with
its token; (2) pass `scope: "machine"` at `:418` and confirm none of the logged routes sits behind
`requireFullScope`; (3) on the first accepted attest let the device send a new public key made on the
device, store it, and refuse the flash-time key from then on (new optional field); (4) before a new
session is made, delete the device's earlier one.

**O6. Medium, rest.** The owner hint is still unsigned (F26 only caps it), and a hinted code can
still end in a full sign-in. Fix: accept the hint only with a signature of the device's stored key.
Left: needs the TV and headset apps to sign, and decides what a re-authing device receives.

**O7. Medium, only when company OIDC is switched on** (`http.ts` `/auth/oidc`). The ID token is not
checked (signature, issuer, audience, nonce), the state is not tied to the browser. Left: a correct
fix is a key-set fetch and token check; the simpler one is to remove OIDC, which the owner decides.

**O8. Medium. Owner and admin are decided by e-mail address without asking whether it is proven**
(`ownerAllowlist.ts:38`, `auth.ts:1373`), and password guessing is limited per instance on a key the
caller sets (`http.ts:917`). Not changed: a wrong step locks the owner out. Sharpened fix, in this
order: (1) put the owner's user document id in `CLOUD_PREVIEW_OWNER_USER_IDS` (already read by
`isOwnerUserId`) and confirm admin still opens; (2) only then empty the four e-mail variables, or
make `isOwnerEmail` require `emailVerified`; (3) limit failed password sign-ins per address in
`rateLimits` with a growing delay, never a lock, and never for Google or Apple sign-in, so nobody
can lock the owner out by typing wrong passwords for the owner's address.

**O9. Medium, outside this scope.** `web/lib/oauth.ts` takes unproven addresses from Microsoft,
GitHub and GitLab. F2 removes the effect at the backend.

**O10. Medium. The relay password is one per account, stored readable, and a client can set any
value** (`userSettings.ts:1014`, `:1106`). Left: refusing a value that is in use would tell a
stranger that it is somebody's password; the real fix is that only the backend makes it, which
changes what the agent and the apps may send.

**O11. Low.** A push-token row is taken over by install id. Left: needed when a phone changes user.
**O12. Low, rest.** `/mesh/join` scans the whole table per join. Left: needs a counter table.
**O14. Low.** `/sdk/token/validate` gives the owner's address and name to a token holder. Left: SDK
clients read those fields.
**O15. Low.** Friend search tells whether an address has an account. Left: goes with the old product.
**O16. Low.** A stored-file id is used without proof of who uploaded it. Left: ids are not guessable.
**O18. Low.** WhatsApp join codes are 40 bits, reusable, 14 days. Left: delivery is off.
**O19. Low, dead today.** Old sync functions do not check a device's owner. Left: they cannot be
called while no Convex identity provider is configured; remove with the old product.
**O20. Design.** Session hashes work as credentials on about 145 public functions (six closed in
F18). Left: each needs a route first; too wide for one change.

New in round two, open:
- The network address used for limits is the first `X-Forwarded-For` value (`rateLimiter.ts:33`).
  Whether a caller can set it on Convex was not measured. The per-account limit on approve does not
  depend on it; the 300-for-everybody limit covers the page that needs no sign-in.
- The short code keeps its length (about 3.3 billion values). With the limits a stranger gets at
  most 28,800 tries a day against all waiting codes together. A longer code needs every client.

## 5. Removal: when does it take effect

| Removed | Backend | Still open |
|---|---|---|
| Share | Next request: share and its tickets are deleted; `ticketOpens` refuses. | Relay keeps a yes for 30 s. The box keeps a yes for 30 s, 5 minutes if the backend is unreachable (`desktop/agent/box_guest.go:54`). |
| Guest signs out or loses the account | Next check: the ticket names the sign-in, and a deleted or expired sign-in opens nothing (F21). | The same 30 s at relay and box. Tickets made before F21 name no sign-in and stop at once. |
| Box | Next request: sessions bound to the device, shares, SDK tokens are deleted; heartbeat refused; relay checks refuse (F6); a token from before the removal cannot register it again (F22). | The live tunnel is not dropped by the relay; requests stop when the relay asks again (60 s); a browser cookie minted earlier lasts 15 minutes (`relay/webview_cookie.go:78`). The box accepts its stored token with no network. |
| Session | Next request: the row is deleted, every lookup fails. | Token rotation keeps the previous token valid for about 2 minutes (`auth.ts:625`). |
| Device signature access | Next request (`devices.ts` checks the removed mark). | None found. |
| Relay password rotated | Next backend check. | Relay keeps the old one 60 s. |

Self-hosted relay without backend: one shared password, no owner scoping. One owner's own relay by
design; it must never serve more than one account.

## 6. Before a backend deploy: what the owner must set or confirm

1. `CONVEX_INTERNAL_SECRET` is set on the backend and, with the same value, on the web deploy
   (`scripts/provision-convex-internal-secret.sh`; check with `scripts/verify-convex-auth-gate.sh`).
   If it is missing, every sign-in through the web server (Google, Apple and the others) answers
   503 `SERVER_SECRET_NOT_CONFIGURED`. Existing sign-ins keep working. Only for a transition:
   `npx convex env set YAVER_ALLOW_UNSET_INTERNAL_SECRET 1`; remove it afterwards.
2. The relay proves itself, or the escape is set. Until the relay is changed and redeployed, set
   `npx convex env set YAVER_ALLOW_UNPROVEN_RELAY 1`. Without one of the two, every box is
   unreachable through the relay (the relay reports "could not check"; LAN and tunnel paths are not
   affected). The relay change, exactly: in `relay/server.go`, the two calls at `:781`
   (`/relay/validate`) and `:855` (`/relay/resolve-sig`) must send the header
   `X-Relay-Secret: <value of the relay's CONVEX_PRESENCE_SECRET>`. The backend compares it with
   `RELAY_BACKEND_SECRET` (Convex env) or, when that is not set, with the stored
   `relay_presence_secret` that `/devices/presence` already uses. Then remove the escape.
3. `TEST_MODE_ENABLED` is not set in production (`http.ts:1955` signs in as any address when it is).
4. `CLOUD_PREVIEW_OWNER_USER_IDS` or the owner e-mail variables are as before; nothing here changed
   the admin gate.
5. Schema: two new optional fields (`provisionedDevices.mintedByUserId`, `boxTickets.sessionId`).
   No migration.

Client changes that go with it (not made here):
- `desktop/agent/smoke_relay_password.go:156` calls `/relay/validate` itself and now gets 503;
  remove that step or accept `relay_caller_unproven`.
- Approve screens: an expired or used code now answers 404 `invalid_code` (was 410, 409); 429
  `too_many_attempts` after 5 wrong codes per account or 20 per network. A page that keeps asking
  `/auth/device-code/info` for a code after it expired counts wrong guesses; stop at the first 404.
- `/devices/register` can answer 410 `device_removed`; the agent should show "sign in again".
- From round one, still to do in the clients: a foreign device id answers "Device not found"
  (was "Unauthorized"); `<deviceId>.<expose domain>` without relay password or device signature
  answers 401; Microsoft, GitHub and GitLab accounts see box invitations only after the
  confirmation link.
- Pre-made devices minted before F20 and not yet claimed can no longer be re-minted or revoked
  (they have no recorded maker); they can still be claimed.

## 7. Tests

```
cd backend/convex
node --experimental-strip-types --test ownership.test.ts boxPolicy.test.ts ownershipWiring.test.ts
```

- 42 tests, all pass (27 after round one).
- Round two: 42 guards were switched off once each in a scratch copy (20 pure rules, 22 call
  sites). Every one made a test fail; the real files were not changed for this.
- Type check with the compiler under `web/`: 12 errors before, the same 12 after (missing packages
  and old ones in `cloudMachines.ts`, `passkeys.ts`).
- The other 52 test files in the folder give the same result before and after; those that fail
  read files outside `backend/convex` or import packages that are not installed.

## Not verified

- Nothing was deployed and no request was sent to a running backend or relay.
- Whether `CONVEX_INTERNAL_SECRET`, a relay secret and `TEST_MODE_ENABLED` are set in production.
- Whether per-user managed relays (`provisionRelay.ts`) carry `CONVEX_PRESENCE_SECRET`. If not,
  they need it before the escape in section 6 is removed.
- Whether a box's own session row carries its device id (round one). F22 closes the known effect.
- Nothing in `relay/` was compiled or tested in either round (free disk below the Go build limit).
- Convex behaviour that the pure tests cannot show: that a returned refusal keeps its counter write
  (it follows from "a mutation that throws writes nothing", stated in Convex's documentation).
- Round-one items still unverified: GitHub App installs (F1), company OIDC use (F3, O7), internal
  functions as a group, the agent and the apps beyond the paths named.
