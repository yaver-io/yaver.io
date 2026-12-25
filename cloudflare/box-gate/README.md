# box-gate: the Worker in front of every box

Stage 1. Code and tests only. **Not deployed.** Design: `docs/BOX_REMOTE_PATH.md` sections 5.1, 5.2, 5.5.

From outside, a box is reached at `<label>.<box-zone>`: a Cloudflare tunnel, one per box, with this
Worker in front. The Worker lets a request through only when it carries a grant that the
coordination service (`signin/`) signed for that exact box name. Every refusal is the same answer:
`404` with the body `{"error":"not_found"}`. A caller cannot tell "no grant" from "expired", "not
your box", "removed" or "no such box".

## What it holds

Public keys only: one or two Ed25519 public keys of the coordination service, the zone name, and a
read binding to the closed list. No API token, no private key. A leaked Worker cannot make a grant.

## What it checks, in order

1. The host is `<32 hex characters>.<box-zone>`.
2. The path is a box route (`BOX_PATHS` in `src/gate.ts`; the same list as the tunnel's ingress).
3. No credential is in the URL (`token`, `access_token`, `grant`, `ticket`, `__rp`).
4. The grant is in the header `X-Yaver-Box-Grant`. It is never read from the URL.
5. The Ed25519 signature, with either configured key, over the bytes as received.
6. The fields: role `owner` (no share id) or `guest` (with a share id).
7. The time: `issuedAt - 30 s <= now < expiresAt`, and a lifetime of at most 5 minutes.
8. The grant's label equals the host's label.
9. The box, and for a guest the share, are not on the closed list. If the list cannot be read: no.

Then the request goes on to the tunnel. The grant header is forwarded unchanged because the box
verifies it again by itself. Removed on the way: `X-Forwarded-For`, `X-Forwarded-Host`,
`X-Forwarded-Proto`, `X-Real-IP`, `Forwarded`, `X-Yaver-Gate*`, and `Authorization: Bearer ...` (a
user's sign-in never goes to a box through a carrier; other `Authorization` schemes stay, the box's
per-request proof uses one). Set by the gate: `X-Forwarded-For` (from `CF-Connecting-IP`) and
`X-Yaver-Gate: 1`. The box must not treat either as proof of anything.

## Files

| File | What |
|---|---|
| `src/gate.ts` | The whole decision, with no Worker globals, so the tests run the deployed code |
| `src/index.ts` | The Worker `fetch` handler |
| `test/gate.test.ts` | The tests, including the vectors made by the Go service |
| `wrangler.toml` | Placeholders only |

## Tests

No dependencies, no `npm install`. Node 23 or newer.

```bash
cd cloudflare/box-gate
node --experimental-strip-types --test test/gate.test.ts
```

The grant encoding is pinned by `signin/testdata/grant_vectors.json`, which this test loads. If the
Go side changes the encoding, this test fails.

## How it will be deployed (later, with the owner's yes)

1. A Cloudflare zone used only for boxes, and a KV namespace for the closed list.
2. On the owner's machine, with a deploy token scoped to Worker scripts and routes on that zone:
   fill `BOX_ZONE`, `GRANT_PUBLIC_KEYS` (printed by `signin keygen`), the KV namespace id and the
   route `*.<box-zone>/*`. These values are not committed.
3. Through the repository's one deploy path (`./deploy/deploy.sh`), once a target for it exists.
   Never by hand, never to check something.

## To verify against Cloudflare's documentation before deploy

- The Worker runtime accepts `{ name: "Ed25519" }` for `importKey("raw", ...)` and `verify`.
- A proxied name on a zone with the route `*.<box-zone>/*` cannot reach its tunnel without passing
  this Worker, and `fetch(request)` inside the Worker goes to that name's tunnel.
- How fast a KV write is seen by the Worker everywhere. KV is eventually consistent. If that is
  tens of seconds, "removing a share closes the way at once" needs another store (a Durable Object)
  or must be stated as "within N seconds". The box's own check is the second line either way.
- Whether a client can send `CF-Connecting-IP` itself (the gate copies it to `X-Forwarded-For`).
- The cost of one KV read (owner) or two (guest) per request, with a picture polled as single
  frames.
