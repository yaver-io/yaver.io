# User isolation audit: backend and relay

Date: 2026-12-25. Order: one user must not reach another user's data.
Builds on `docs/BOX_REMOTE_PATH.md` (sections 2 to 4); nothing there is repeated.
Scope read: all 287 routes in `backend/convex/http.ts`, all 201 public Convex functions, the relay
(`relay/*.go`), and the three Cloudflare Workers from git (`access-channel/`, `gateway/`, `download/`).
Scope changed: `backend/convex/` and `relay/` only. Nothing was deployed.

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
| Relay checks at the backend | `http.ts:5693`, `:5751`, `userSettings.ts:1840`, `devices.ts:2750` | fixed now (removed box refused); open: no caller proof, see O4 |
| Device functions (alias, tags, offline, remove, update, flight, ...) | `devices.ts`, 13 functions | fixed now (one answer for foreign and missing) |
| Device lookup by hardware id | `http.ts:2268`, `devices.ts:861` | fixed now |
| Device register | `http.ts:2200`, `devices.ts:632` | fixed now (new token keeps the caller's scope); owner check was already there |
| Heartbeat | `http.ts:2576`, `devices.ts:1183` | safe (owner checked, removed refused, addresses dropped) |
| Sign-in with a short code | `http.ts:6070` to `:6400`, `deviceCode.ts` | fixed now (approve needs a full sign-in; shown address from session); open: O3, O6 |
| E-mail + password, reset, confirm link | `http.ts:1049` to `:1640`, `auth.ts` | fixed now (password functions made internal); open: O8 |
| Google, Apple sign-in | `web/lib/oauth.ts`, `http.ts:2100`, `auth.ts:751` | safe (both refuse an unproven address) |
| Microsoft, GitHub, GitLab sign-in | `web/lib/oauth.ts:353`, `:405`, `:422`, `auth.ts:723` | fixed now at the backend (address not trusted); web side open, O9 |
| Company OIDC sign-in | `http.ts:10826`, `admin.ts:1360` | fixed now (no take-over by address); rest open, O7 |
| Account join and merge | `auth.ts:263`, `:1084` to `:1280` | safe (needs both sessions and the second factor) |
| Server-to-server sign-in routes | `http.ts:868`, five routes | open, O1 |
| Settings, relay password, shortcuts | `http.ts:5430` to `:5625`, `userSettings.ts` | safe across users; weak password rule, O10 |
| Metrics, events, usage, placements, snapshots, intents | `http.ts:4020` to `:5300` | safe |
| GitHub App token for a repository | `http.ts:4743` | fixed now (closed to all but the proven platform owner) |
| Push token register | `http.ts:5787`, `pushNotifications.ts:120` | open, O11 |
| Mesh | `http.ts:3326` to `:3460`, `mesh.ts` | safe for reads; open O12 |
| Access channel (backend and Worker) | `http.ts:3558` to `:3700`, `accessChannel.ts`, `access-channel/src` | safe (one room per account, signed token) |
| Pre-made devices (mint, claim, attest) | `http.ts:2426`, `:2511`, `provisioning.ts` | open, O2, O5 |
| Bring-your-own machine | `http.ts:7940`, `:7981` | fixed now (own, self-brought, empty row only) |
| Cloud machines, billing, subscription | `http.ts:7060` to `:8540` | safe by owner; `/machines` fixed now (hash no longer returned); open O13 |
| Machine-token routes | `http.ts:9461` to `:9640` | safe (token bound to its row) |
| SDK tokens, security events | `http.ts:8747` to `:8975` | weak, O14 |
| Friends ("connections") | `http.ts:8978` to `:9130` | open, O15 |
| Project files, feedback items | `http.ts:9144` to `:9440` | safe by owner; open O16 |
| Admin routes | `http.ts:10103`, `admin.ts` | fixed now (narrow token is not admin); open O8, O17 |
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

## 4. Open, by severity

**O1. Critical if one setting is missing. Server-to-server sign-in routes are open when
`CONVEX_INTERNAL_SECRET` is not set** (`http.ts:868`). Then anyone can create a session for any
user (`/auth/create-session`), join a provider to any account (`/auth/upsert-user`,
`/auth/oauth-link/complete`), and skip the first factor (`/auth/totp/create-pending`).
Fix: owner checks that the value is set on the backend and on the web deploy, then the function
answers 503 when it is missing. Not done now: with the value missing, that change stops Google and
Apple sign-in. Same class: `/auth/test/oauth-signin` (`http.ts:1947`) signs in as any address when
`TEST_MODE_ENABLED` is on; check it is off in production.

**O2. High. A pre-made device hands its maker a full sign-in for the buyer.**
`provisioning.ts:413`: after the buyer claims the device, whoever holds the flash-time key and claim
secret gets a new full session for the buyer on each call of `/devices/provision-attest`.
Fix: mint that session with scope "machine" (`createSession` takes a scope since F4), and let the
device enrol a new key on first start. Not done now: it changes what a real box may call.

**O3. High for the box. A stranger who guesses a pending short code binds the waiting box to the
stranger's account.** The code space is about 3.3 billion, life 15 minutes. `getDeviceCodeInfo`
(`deviceCode.ts:253`) is a public function with no limit and says whether a code exists; the
8-tries counter only runs on a code that exists. Fix: count wrong guesses per session and per
address in `rateLimits` (5 per 15 minutes), make `getDeviceCodeInfo`, `createDeviceCode`,
`pollDeviceCode`, `claimDeviceCode`, `lanConfirmDeviceCode` internal behind their routes, and
lengthen the code. Needs a check of the phone app and the agent, which call some of these directly.

**O4. Medium. The two relay routes at the backend need no proof of who asks**
(`http.ts:5693`, `:5751`). `/relay/resolve-sig` gives the owner's user id and plan for any device
id. `/relay/validate` has no limit on guesses and tells a valid password from a dead session.
Fix: a shared secret between relay and backend in a header, a rate limit, one refusal text for
callers without the secret. Needs a new setting on relay and backend.

**O5. Medium. Anyone signed in can overwrite or revoke a pre-made device that is not yet claimed**
(`provisioning.ts:121`, `:332`). Fix: store `mintedByUserId` (new optional schema field) and
require it.

**O6. Medium. Anyone can put an approval request on a chosen user's phone**
(`deviceCode.ts:43`, `:83`): the owner hint is taken from an unsigned request, and the minted
session can be full. Fix: accept the hint only with a signature of the device's stored key; force a
narrow scope for hinted codes.

**O7. Medium, only when company OIDC is switched on** (`http.ts:10826`). The ID token is not
checked (signature, issuer, audience, nonce), the state is not tied to the browser, and the
allowed-domain test reads unproven fields. Fix: validate the ID token against the server's keys,
bind state to a cookie, list allowed return addresses. OIDC is not part of the box product; the
simplest fix is to remove it.

**O8. Medium. Owner and admin are decided by e-mail address without asking whether the address is
proven** (`ownerAllowlist.ts:38`, `http.ts:10123`, `auth.ts:1373`). The login limit is per
instance and keyed on a header the caller sets (`http.ts:917`), so password guessing is not
limited. Fix: require `emailVerified` for the e-mail list or list by document id only; count
failed logins per address in `rateLimits`. Not done now: a wrong step locks the owner out of
admin.

**O9. Medium, outside this scope. `web/lib/oauth.ts`** takes Microsoft's address from `email` or
`preferred_username` unchecked (`:353`), any GitHub address including unproven (`:405`), and
GitLab's without its verified flag (`:422`). F2 removes the effect at the backend. Fix at the
source: require a proven address, or remove the three providers (the plan keeps Google and Apple).

**O10. Medium. The relay password is one per account, stored readable, and a client can set any
value** (`userSettings.ts:1014`, `:1106`). Two users with the same value resolve to whichever row
comes first. Fix: backend generates it only; unique; later one credential per box
(`BOX_REMOTE_PATH.md` 5.3).

**O11. Low. A push-token row is taken over by install id** (`pushNotifications.ts:136`). Needed
when a phone changes user, so not changed. Fix: index by user and install id.

**O12. Low. `/mesh/join` accepts any unused device id, with no limit per user, and scans the whole
table for each join** (`mesh.ts:69`, `:89`). One user can make joins fail for everyone.
Fix: require an own device row, cap nodes per user, allocate from a counter.

**O13. Low. Machine routes answer 404 for missing and 403 for foreign** (`http.ts` near `:7384`,
`:7489`, `:8103`, `:8169`; `cloudMachines.ts:3245`). `pauseMachine` (`cloudLifecycle.ts:1772`)
deletes a provider server without checking the row is Yaver-managed; F10 closes the known way in.
Fix: one 404; origin check inside `pauseMachine`.

**O14. Low. `/sdk/token/validate` gives the owner's address and name to any holder of the token;
rotation always issues a one-year token** (`auth.ts:1976`, `:2007`).

**O15. Low. Friend search tells any signed-in user whether an address has an account and returns
its name** (`connections.ts:317`). Old product; remove with it.

**O16. Low. A stored-file id is used without proof that the caller uploaded it, and is deleted on
a failed check** (`projectArtifacts.ts:232` to `:300`). Ids are not guessable.

**O17. Low. Admin export returns recovery codes and the relay password of any user**
(`admin.ts:1033`). Fix: an explicit field list.

**O18. Low. WhatsApp join codes are 40 bits, reusable, 14 days** (`whatsapp.ts:95`). Delivery is
off today because no device publishes an endpoint.

**O19. Low, dead today. `batchSync`, `syncTmuxSessions`, `upsertPackage`, companion and GPU
functions take a device id and do not check its owner.** They cannot be called while no Convex
identity provider is configured. `resolveUser` would then match by address only. Remove them with
the old product, or add the owner check before any identity provider is configured.

**O20. Design. Session hashes work as credentials on public Convex functions.** About 150 public
functions take `tokenHash`. A hash from a table dump or a log line is enough; no bearer is needed.
Fix: make them internal behind the routes, as `boxes.ts` already is.

## 5. Removal: when does it take effect

| Removed | Backend | Still open |
|---|---|---|
| Share | Next request: share and its tickets are deleted (`boxes.ts` unshare); `ticketOpens` refuses. | Relay keeps a yes for 30 s. The box keeps a yes for 30 s, 5 minutes if the backend is unreachable (`desktop/agent/box_guest.go:54`). |
| Guest signs out or loses the account | Account deletion removes shares and tickets. | A plain sign-out leaves the guest's tickets valid up to 12 hours: a ticket is not tied to the session that made it. Fix: store the session id on the ticket (new optional field) and check it. |
| Box | Next request: sessions bound to the device, shares, SDK tokens are deleted; heartbeat refused (`devices.ts:1215`); relay checks refuse (F6). | The live tunnel is not dropped by the relay; requests stop when the relay asks again (60 s), a browser cookie minted earlier lasts 15 minutes (`relay/webview_cookie.go:78`). A session not bound to the device id survives and can register the box again. The box accepts its stored token with no network (`BOX_REMOTE_PATH.md` section 4, rule 5). |
| Session | Next request: the row is deleted, every lookup fails. | Token rotation keeps the previous token valid for about 2 minutes (`auth.ts:625`). |
| Device signature access | Next request (`devices.ts:2750` checks the removed mark). | None found. |
| Relay password rotated | Next backend check. | Relay keeps the old one 60 s. |

Self-hosted relay without backend: one shared password, no owner scoping; with `--allow-open` no
check at all (`relay/server.go:684`, `relay/main.go:163`). That is one owner's own relay by
design. It must never serve more than one account.

## 6. Tests

```
cd backend/convex
node --experimental-strip-types --test ownership.test.ts boxPolicy.test.ts ownershipWiring.test.ts
```

- 27 tests, all pass.
- `ownership.test.ts` and `boxPolicy.test.ts` cover the three named cases: user B with user A's
  box id, an expired or removed share, a removed box. All give the same answer as an unknown id.
- Each guard was switched off once in a scratch copy: 21 rules in the two pure files and 7 call
  sites read by `ownershipWiring.test.ts`. Every one made a test fail. The real files were not
  changed for this.
- The whole backend was type-checked with the compiler against the `convex` package found under
  `web/`. No new error in a changed file.
- `relay/expose_auto_auth_test.go` is written and formatted. It was not compiled or run.

## Not verified

- Nothing in `relay/` was compiled or tested: free disk was below the 2 GB limit for Go builds.
  `gofmt` reports the two touched files clean.
- No request was sent to a running backend or relay. All findings come from reading code.
- Whether `CONVEX_INTERNAL_SECRET` is set and `TEST_MODE_ENABLED` is off in production (O1).
- Whether the Yaver GitHub App is installed on anybody's repository (F1), and whether company OIDC
  was ever switched on (F3, O7).
- Whether a box's own session row carries its device id. If not, removing the box does not end
  that session (section 5).
- Most backend tests in the folder cannot run here (they import built `.js` files or packages that
  are not installed), so they were not used as a check.
- Clients were not updated. Known effects: a foreign device id now answers "Device not found"
  instead of "Unauthorized"; unshare of a foreign id answers ok and does nothing; a request to
  `<deviceId>.<expose domain>` without a relay password or device signature answers 401; accounts
  made through Microsoft, GitHub or GitLab see box invitations only after the confirmation link.
- `cloudLifecycle.ts`, `cloudMachines.ts` beyond the routes named, `managedRelays.ts`,
  `relayPool.ts`, `provisionRelay.ts`, `userDomains.ts` and `plans.ts` were read only where a route
  led into them. Internal functions were not audited as a group.
- The agent (`desktop/agent/`) and the apps were read only to follow a relay or backend path.
- Three sub-audits of `http.ts` were done by helper sessions. Their critical and high findings
  were re-read in code before any fix; their low findings were not all re-read.
