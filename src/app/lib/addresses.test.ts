/**
 * IP addresses hide as dots, and nothing else does. Run with `pnpm test:ui`.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { HIDDEN, hideAddresses, shownAddress, statsShown } from "./addresses.ts";

test("IPv4 and IPv6 addresses, with ports, become dots", () => {
  assert.equal(hideAddresses("102.39.65.225:52914"), HIDDEN);
  assert.equal(hideAddresses("192.168.1.20"), HIDDEN);
  assert.equal(hideAddresses("[2001:db8::1]:443"), HIDDEN);
  assert.equal(hideAddresses("2001:db8:85a3::8a2e:370:7334"), HIDDEN);
  assert.equal(hideAddresses("fe80::1"), HIDDEN);
  assert.equal(hideAddresses("Straight from this device, at 10.0.0.5:7480."), `Straight from this device, at ${HIDDEN}.`);
});

test("names, times and numbers stay", () => {
  assert.equal(hideAddresses("https://euc1-1.relay.n0.iroh-canary.iroh.link./"), "https://euc1-1.relay.n0.iroh-canary.iroh.link./");
  assert.equal(hideAddresses("relay.example.org"), "relay.example.org");
  assert.equal(hideAddresses("at 12:30"), "at 12:30");
  assert.equal(hideAddresses("1452 bytes"), "1452 bytes");
  assert.equal(hideAddresses("v0.7.1"), "v0.7.1");
});

test("off shows addresses as they are", () => {
  assert.equal(shownAddress("10.0.0.5:7480", false), "10.0.0.5:7480");
  assert.equal(shownAddress(null, true), null);
});

test("call stats hide every address, for each person too", () => {
  const s = {
    remote: "102.39.65.225:52914",
    relay: null,
    connections: [{ remote: "[2001:db8::1]:443", relay: "https://relay.example.org./" }],
  };
  const shown = statsShown(s as never, true);
  assert.equal(shown.remote, HIDDEN);
  assert.equal(shown.connections[0].remote, HIDDEN);
  assert.equal(shown.connections[0].relay, "https://relay.example.org./");
  assert.equal(statsShown(s as never, false), s);
});
