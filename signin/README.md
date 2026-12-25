# signin: the Yaver Box coordination service (stage 1)

Code and tests only. **Not deployed, and it has never called the real Cloudflare API.**
Design: `docs/BOX_REMOTE_PATH.md` section 0 (the owner's decision) and 5.1 to 5.5.

## What it is

From outside, a box is reached through one Cloudflare tunnel per box, with a Worker in front
(`cloudflare/box-gate/`). This service is the only place that knows which box belongs to whom:

- it pairs a box: makes its tunnel and its random name, and hands the box its tunnel token sealed to
  the box's own key;
- it keeps shares;
- it issues **grants**: a 5 minute, signed permission for one user to reach one box name;
- it removes boxes and shares, and closes their way at once;
- it rotates a box's tunnel credential without the owner at the box;
- it is the only holder of the Cloudflare provisioning token.

The rule above all others: one user never reaches another user's box or data. "Not yours",
"expired", "removed" and "does not exist" are one answer: `404`, body `{"error":"not_found"}`,
byte for byte, on every route.

## What stage 1 does NOT do yet

- **Sign-in itself.** It asks the existing backend who a bearer is (`GET /auth/validate`). The
  Convex-compatible sign-in routes and the data move of section 5.6 are not here.
- **The box side** (`desktop/agent/box_grant.go`): verifying the grant on the box, the per-request
  proof with `clientKey`, fetching and running the sealed tunnel token, the 30 second share check.
- **The app side**: asking for a grant, renewing it, sending it in the header.
- **End-to-end sealing of section 5.4** (bodies, answers, signalling). `clientKey` is carried in
  the grant for it; nothing uses it yet.
- **The signed "close share" message to the box** (5.3, share removed, step 3). The share is
  removed and put on the closed list; the box's own check is what ends a live screen.
- **Inviting a guest by e-mail.** A share takes a user id. Accepting an invitation stays where it is.
- **A real database.** See "Storage".
- **A limit before sign-in is checked.** The limits here are per signed-in caller. A flood of
  made-up bearers still reaches the sign-in backend; that needs a limit by network address, which
  depends on what sits in front of this service.

## Routes

A signed-in user (`Authorization: Bearer <session>`; never in a URL):

| Route | What |
|---|---|
| `POST /box/grant` `{boxId, clientKey}` | Owner or active guest: `{name, boxPublicKey, grant, expiresAt}`. Anyone else: the 404. |
| `POST /boxes` `{boxId, publicKey, signKey, proof}` | Pair a box. Answers `{boxId, name, sealedTunnelToken, rotationId}`. |
| `GET /boxes` | The caller's own boxes with their shares. No name, no tunnel id. |
| `DELETE /boxes/{boxId}` | Remove a box. `200` when all is done, `202` when the provider part is still being retried; the body says which. |
| `POST /boxes/{boxId}/rotate` | Rotate the tunnel secret and queue the new sealed token for the box. |
| `POST /boxes/{boxId}/shares` `{guestUserId, expiresAt}` | Share (`expiresAt` 0 = no end). At most 20 per box. |
| `DELETE /boxes/{boxId}/shares/{shareId}` | Remove a share. `200`, or `202` when the Worker's list is still being retried. |
| `GET /shares` | The active shares the caller holds as a guest: `{shareId, boxId, expiresAt}`. |

A box, signed with its own Ed25519 device key (headers `X-Yaver-Box-Id`, `-Time`, `-Nonce`,
`-Signature`; see `boxauth.go`). No user token. These do not go through the tunnel.

| Route | What |
|---|---|
| `GET /box/self/tunnel-token` | `{closed, pending: {rotationId, sealed} or null}`. A removed box gets `{closed: true}`. |
| `POST /box/self/tunnel-token/confirm` `{rotationId}` | The box runs on the new token; old connections are cleaned. |
| `POST /box/self/share-active` `{shareId}` | `{active}` for a share of this box only. |

`GET /healthz` answers `{"ok":true}`.

Other answers: `401 not_signed_in`, `503 identity_unavailable` (the sign-in backend could not be
asked: never treated as a yes), `429 too_many_requests`, `413 body_too_large`, `502
provider_failed` (with the step), `409 already_paired`, `409 box_recently_removed`, `403
bad_pair_proof`, and for a box whose signature is right: `401 stale_request` (with the server's
time) and `409 replay`.

## The grant

```
token   = "v1." + b64url(payload) + "." + b64url(signature)
payload = JSON: boxId, label, userId, role, shareId, clientKey, issuedAt, expiresAt
signed  = ASCII "yaver-box-grant-v1." + b64url(payload), Ed25519
```

base64url without padding, times in unix seconds, lifetime 5 minutes. `role` is `owner` (`shareId`
empty) or `guest`. A verifier checks the signature over the bytes it received and only then reads
them. The header is `X-Yaver-Box-Grant`. A grant never goes in a URL.

`testdata/grant_vectors.json` pins this. It holds public keys and signed examples only; the keys
that signed them were thrown away. The Worker's tests load the same file. Regenerate it only when
the encoding changes on purpose: `go test -run TestGrantVectors -update-vectors`.

## Pairing proof

`POST /boxes` needs a signature made by the box, with its device key, over
`"yaver-box-pair-v1"`, box id, public key, sign key, time and a nonce, joined by newlines
(`pairProofText` in `server.go`). It is at most 5 minutes old and works once. Without it a
signed-in user could register a box id they do not hold and receive the grants for it.

## Sealed tunnel token

Standard library only (`seal.go`): a fresh X25519 key, HKDF-SHA256, AES-256-GCM, with the box id
bound in. Only the box can open it. This service cannot read back what it queued, and the state
file holds no readable token.

## Storage

`internal/store`: one JSON file, a mutex, written whole with an atomic rename, mode 0600. It
survives a restart. **It is for this stage only and must be replaced by a real database before
production**: one process, all state in memory, no history, no backup. The `Store` interface is
the seam. The record maps are private to that package; a handler can only reach a box through
`BoxForOwner` or `BoxForCaller`, which answer "not found" for every reason alike.

Removed boxes stay as a closed record, so the box can be told at its next signed contact that it
has no owner. A removed box id cannot be paired again for about 6 minutes, until every grant
issued before the removal has run out.

## Environment

Every one is required. A missing one ends the process with exit code 2 and names it; nothing falls
back to a built-in value.

| Name | What |
|---|---|
| `SIGNIN_LISTEN` | Address to listen on, for example `127.0.0.1:8787` |
| `SIGNIN_DATA_FILE` | Path of the state file |
| `SIGNIN_UPSTREAM_AUTH_URL` | Base URL of the sign-in backend (`/auth/validate` is asked there) |
| `SIGNIN_GRANT_KEY_FILE` | File with the Ed25519 signing key, mode 0600 (`signin keygen <file>`) |
| `SIGNIN_BOX_ZONE` | The zone used only for boxes |
| `SIGNIN_BOX_ORIGIN_PORT` | The port on the box the tunnel points at |
| `SIGNIN_CF_API_BASE` | Base URL of the Cloudflare API |
| `SIGNIN_CF_API_TOKEN_FILE` | File with the provisioning token, mode 0600 |
| `SIGNIN_CF_ACCOUNT_ID` | Cloudflare account of the boxes |
| `SIGNIN_CF_ZONE_ID` | Id of the box zone |
| `SIGNIN_CF_KV_NAMESPACE_ID` | Id of the closed-list store the Worker reads |

The two URLs must be `https`; plain `http` is accepted only for `127.0.0.1` / `localhost`. A secret
file that group or others can read is refused. No secret is read from the environment itself.

## Run locally

```bash
cd signin
go test ./...                              # everything, against local stand-ins
go run . keygen /path/to/grant.key         # makes the signing key, prints the public key
# set the eleven variables above, then:
go run .
```

There is no mode that runs without a provider. For a local run, point `SIGNIN_CF_API_BASE` at a
local stand-in on `127.0.0.1` (the one in `helpers_test.go` implements every path this service
calls). Do not point a development run at the real API.

The first log line, `[signin] starting ...`, is written before anything that can fail. When it does
not serve, the next line says `NOT serving` and why.

## Limits and timeouts

- `/box/grant`: 30 at once, one more every 2 seconds, per caller. Pairing and rotation: 5 at once,
  one more per minute, per caller.
- Request body: 16 KiB. Headers: 16 KiB.
- Sign-in backend: 5 seconds. A yes is remembered for 30 seconds under the SHA-256 of the bearer;
  the bearer itself is never stored. A no is never remembered. So a sign-out is seen here at most
  30 seconds late.
- Cloudflare: 15 seconds per call.
- A box's signed request: at most 60 seconds old, nonce used once, and nothing signed before this
  process started is accepted (the nonce table is in memory).

## VERIFY points

Every one is marked `// VERIFY against Cloudflare docs` in `provider.go`. None was checked against
Cloudflare; they are written from memory and exercised only against the local stand-in.

1. `POST /accounts/{account_id}/cfd_tunnel` with `{name, config_src: "cloudflare", tunnel_secret}`
   (base64 of 32 bytes); the tunnel id is `result.id`.
2. `GET /accounts/{account_id}/cfd_tunnel/{tunnel_id}/token` answers the run token as a JSON
   string in `result`.
3. `PUT /accounts/{account_id}/cfd_tunnel/{tunnel_id}/configurations` with
   `{config: {ingress: [{hostname, path, service}, {service: "http_status:404"}]}}`; that `path` is
   a regular expression on the request path; that a catch-all rule must be last.
4. `POST /zones/{zone_id}/dns_records` with a proxied `CNAME` to `<tunnel_id>.cfargotunnel.com` is
   the supported way to name a tunnel by API; and that such a name on a zone with a Worker route
   always passes through the Worker.
5. `DELETE /zones/{zone_id}/dns_records/{dns_record_id}`.
6. `PATCH /accounts/{account_id}/cfd_tunnel/{tunnel_id}` accepts `{tunnel_secret}`; that the old
   token is refused for new connections at once; that connections made with the old secret stay up
   until cleaned.
7. `DELETE /accounts/{account_id}/cfd_tunnel/{tunnel_id}/connections` drops every connection of the
   tunnel, including a fresh one, which `cloudflared` re-establishes by itself.
8. `DELETE /accounts/{account_id}/cfd_tunnel/{tunnel_id}`; whether connections must be cleaned
   first (done here) or `?cascade=true` is needed.
9. `PUT /accounts/{account_id}/storage/kv/namespaces/{namespace_id}/values/{key_name}` with the raw
   value and `?expiration_ttl=`; and **how fast a write is seen by the Worker in every location**.
10. `DELETE` on the same KV value path.
11. The response envelope `{success, errors: [{code, message}], result}` and `404` for an object
    that is already gone (this client treats a 404 on delete as done).
12. Which token permissions these calls need, and that they can be limited to one account and one
    zone (section 5.1).
13. Account limits on the number of tunnels and DNS names.

Also to verify, in `cloudflare/box-gate/README.md`: Ed25519 in the Worker runtime, that the Worker
route cannot be bypassed, and `CF-Connecting-IP`.
