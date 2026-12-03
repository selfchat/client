---
name: iroh
description: The iroh docs (docs.iroh.computer), saved page by page. Use when working with iroh - endpoints, connections, relays, NAT traversal, hole punching, address lookup (DHT, DNS, mDNS), QUIC streams, ALPN protocols, gossip, blobs, tickets - or when a connection, relay or lookup misbehaves.
---

# iroh

Every page of https://docs.iroh.computer, saved on 2026-11-19, one file per page in `references/`. A link to `https://docs.iroh.computer/<path>` is `references/<path>.md`.

## Use it

1. Find the page: the topic map below, or the full list in [`references/INDEX.md`](references/INDEX.md). For a word or API name, search `references/` for it.
2. Read the whole page before writing code from it. Pages build on each other through links; follow the ones the task touches.
3. Check the API against the version this repo uses: **iroh 1.4.1** (`Cargo.lock`). The docs describe the latest iroh 1.x, and their examples can name newer or older crate versions (`iroh-mainline-address-lookup` is 0.6.1 here). Rust API details: https://docs.rs/iroh/1.4.1.

## Topic map

| Working on | Read |
|---|---|
| What iroh is, how the pieces fit | `what-is-iroh.md`, `about/faq.md` |
| Creating and configuring an endpoint | `concepts/endpoints.md`, `connecting/creating-endpoint.md` |
| Finding a peer by its key | `concepts/address-lookup.md`, `connecting/dht-address-lookup.md`, `connecting/local-address-lookup.md` (mDNS), `connecting/dns-address-lookup.md` |
| Relays: choosing, running, rate limits | `concepts/relays.md`, `add-a-relay.md`, `iroh-services/relays/self-hosted.md`, `relays/rate-limiting.md` |
| Direct connections and hole punching | `concepts/nat-traversal.md`, `configuring-networks.md` |
| Streams, ALPNs, writing a protocol | `protocols/using-quic.md`, `concepts/protocols.md`, `protocols/writing-a-protocol.md` |
| Accepting or refusing connections | `connecting/endpoint-hooks.md` |
| Gossip (many peers, no receipts) | `connecting/gossip.md`, `examples/chat.md` |
| Blobs, documents, RPC, streaming | `protocols/blobs.md`, `protocols/documents.md`, `protocols/rpc.md`, `protocols/streaming.md` |
| Tickets (an address in a string) | `concepts/tickets.md` |
| Security and privacy guarantees | `concepts/security-privacy.md` |
| Phones, browsers, other languages | `compatibility.md`, `languages/` (Swift, Kotlin, WebAssembly and more) |
| Something isn't connecting | `troubleshooting.md`, `iroh-services/net-diagnostics/usage.md` |
| Versions and compatibility promises | `about/release-policy.md` |

`about/changelog.md` on the site stops at iroh 0.33; for recent changes read https://github.com/n0-computer/iroh/releases. The `*-api.md` pages only point at external API docs.

## How selfchat/client uses iroh

- One endpoint per device, built in `crates/selfchat-core/src/net/mod.rs`: `presets::Minimal`, the device key as the secret key, iroh's default relays, and address lookup through the Mainline DHT (`DhtAddressLookup`) and mDNS (`MdnsAddressLookup`, service `selfchat`). iroh's DNS lookup is not used. `NetConfig::local` turns all of that off for tests (localhost, `MemoryLookup`).
- ALPNs come from selfchat-proto: `selfchat/dm/1` (device to device), `selfchat/node/1` (to personal nodes), `selfchat/link/1` (linking a new device).
- Separate short-lived endpoints: `net/linking.rs` (the new device while linking) and `net/restore.rs` (restoring from a mailbox).
- Our own DHT records (identity records, link codes, friend codes) are pkarr `SignedPacket`s written with `n0_mainline` mutable items, next to the endpoint's own lookup records: see `net/friend_code.rs` and `selfchat_proto::record`.

## Refresh

`python .claude/skills/iroh/refresh.py` downloads the docs again and rebuilds `references/`. Review the diff, then update the date above. Keep this skill the same in selfchat/client and selfchat/mailbox-server, except for the section above.
