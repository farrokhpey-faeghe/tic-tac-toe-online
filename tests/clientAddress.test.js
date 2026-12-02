import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getClientAddress, normalizeIp } from "../server/clientAddress.js";

function fakeSocket(address, forwarded) {
  return {
    id: "sock-1",
    handshake: {
      address,
      headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded }
    }
  };
}

describe("client address for rate limiting", () => {
  it("strips IPv6-mapped IPv4 prefixes", () => {
    assert.equal(normalizeIp("::ffff:127.0.0.1"), "127.0.0.1");
  });

  it("ignores x-forwarded-for unless a proxy is trusted", () => {
    const socket = fakeSocket("10.0.0.8", "203.0.113.9, 10.0.0.1");
    assert.equal(getClientAddress(socket, false), "10.0.0.8");
  });

  it("uses the right-most forwarded hop when a proxy is trusted", () => {
    const socket = fakeSocket("10.0.0.8", "203.0.113.9, 198.51.100.2");
    assert.equal(getClientAddress(socket, true), "198.51.100.2");
  });
});
