# Turkcord coordination

Global username registration, optional public discovery and encrypted online packet fallback. One SQLite-backed Cloudflare Durable Object handles short-code lookup and hibernating WebSockets. The portable client keeps independent identities, direct Iroh connectivity and chat history in each local database.

The Worker configuration uses the SQLite Durable Object migration supported on Workers Free. Deployment requires an account with Workers Free confirmed; Wrangler configuration does not select or change the account plan. No paid resource binding, application account, or shared application secret is configured. Cloudflare plan limits apply to all requests.

## API v1

Each signed POST sends `{"body":[...],"signature":"<Ed25519 base64url>"}`. Sign UTF-8 bytes of `JSON.stringify(body)` with the local identity key; its raw 32-byte public key is the lowercase 64-character hexadecimal identity. All timestamps are UTC Unix milliseconds. No credentials or private keys leave the client.

| Endpoint | Body / response |
|---|---|
| GET /v1/health | `{ok:true,version:1,directory:true,relay:true}` |
| POST /v1/claim | `['turkcord.directory.claim.v1',id,username,issued]` → `{username}`. Requires a fresh signature from the owner. A different key receives HTTP 409. |
| POST /v1/publish | `['turkcord.directory.v1',id,username,name,address,issued,expires]` → `{code}` |
| POST /v1/unpublish | `['turkcord.directory.unpublish.v1',id,issued]` → `{ok:true}` |
| GET /v1/search?q=query | `{records:[{body,signature},...]}` |
| GET /v1/friend/{code} | `{record:{body,signature}}` |
| POST /v1/invite | `['turkcord.directory.invite.v1',owner,recipient,code,issued,expires,encryptedLink]` → `{code}` |
| GET /v1/invite/{code}?recipient=id | `{record:{body,signature}}` |

Friend codes encode the first 60 bits of SHA-256 of the UTF-8 lowercase hexadecimal ID with the alphabet `0123456789ABCDEFGHJKMNPQRSTVWXYZ`. Invitation codes use 12 characters of the same alphabet, generated randomly by the requesting client. Invite links contain the existing recipient-sealed `turkcord://join/v1/` ciphertext. Search returns at most 20 signed records. Username reservations are durable. Each lowercase username belongs to one identity. A retry by the same identity is idempotent. Unpublishing a profile or expiring its public lookup record preserves ownership. Older clients must pass the same ownership check when publishing a directory record.

Directory addresses have exactly four properties, normally `{v:1,id,direct:[],relay:null}`. Relay hints may use HTTPS roots on n0's public relay domains `*.relay.n0.iroh.link` and `*.relay.iroh.network` or administrator-configured `ALLOWED_RELAY_ORIGINS`. The client must also approve relay locations. The public directory never accepts direct socket addresses.

To establish an encrypted packet fallback, connect to `wss://<worker>/v1/socket?id=...&nonce=...&issued=...&signature=...`. Sign `['turkcord.relay.socket.v1',id,nonce,issued]` using a fresh canonical base64url nonce of 16–48 random bytes. Proofs expire within two minutes; the Worker remembers consumed proofs to prevent replay.

Send `{type:'packet',to,mid,cipher,signature}` with the sender's signature over `['turkcord.relay.packet.v1',from,to,mid,cipher]`. The Worker verifies the socket identity and signature, and forwards `{type:'packet',from,mid,cipher,signature}` to the authenticated online peer. Ciphertext is canonical base64url and limited to 256 KiB when decoded. The sender receives `{type:'routed',to,mid}` or `{type:'unavailable',to,mid}`. Routing is only an online transport acknowledgement. The application marks delivery only after receiving its own authenticated peer acknowledgement. End-to-end encryption, authorization, deduplication and offline retries remain the client's responsibility.

## Boundaries

- 1,024 public directory records, 128 active sealed invitations (24 per owner), 64 online sockets and 2,048 consumed socket nonces.
- Publication lifetime up to 24 hours; invitation lifetime up to 48 hours. Expired records disappear from lookups instantly and are pruned on writes and a bounded hourly alarm.
- Signed unpublish removes a record immediately and stores a short-lived replay tombstone. The publisher can create a newer signed record if desired.
- HTTP global 900 requests per minute and 180 per source network address; write and socket-connect operations have additional limits.
- Socket sender traffic limited to 360 packets / 12 MiB encoded per minute. Shared route limit 3,200 packets / 48 MiB encoded per minute. Only one active socket per signed endpoint ID. The Free plan's hard daily limits still apply. The desktop uses longer idle intervals over the fallback and prefers direct Iroh.
- Chat, history, file, voice, video and shared-screen data never enter Worker storage. The Worker does not persist routed packets. Voice/video transport remains direct WebRTC and independent media infrastructure.

## Verification

`node --test tests/coordination-protocol.test.mjs` verifies canonical Ed25519 signatures, short codes, TTL, address validation and packet bounds. `node coordination/test-worker.mjs` uses installed Miniflare locally. Set `MINIFLARE_MODULE` to the absolute Miniflare JavaScript entry file if it is installed outside the project. Miniflare 5.20261217.1 passed the local SQLite Durable Object trial with signed publishing/search/lookup, forged identity and direct IP rejection, sealed invite lookup, signed unpublish and replay prevention, WebSocket nonce rejection, authenticated encrypted packet forwarding and unreachable-recipient handling. This test needs no account, deployment or internet credentials.

References: [SQLite Durable Objects on Workers](https://developers.cloudflare.com/durable-objects/), [Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [WebSocket hibernation](https://developers.cloudflare.com/durable-objects/best-practices/websockets/).
