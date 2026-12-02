/**
 * Resolve a rate-limit key from a Socket.IO handshake.
 *
 * x-forwarded-for is only consulted when the process is configured to trust
 * a reverse proxy (Render, nginx). Otherwise a client could spoof the header
 * and bypass IP limits. With a trusted proxy, the right-most hop is the
 * address that proxy observed; left-most values can be attacker-controlled.
 */

export function normalizeIp(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return "unknown";
  }

  let ip = value.trim();
  if (ip.startsWith("::ffff:")) {
    ip = ip.slice(7);
  }
  return ip || "unknown";
}

export function getClientAddress(socket, trustProxy = false) {
  const remote = normalizeIp(socket.handshake?.address || socket.conn?.remoteAddress || "");

  if (trustProxy) {
    const forwarded = socket.handshake?.headers?.["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim() !== "") {
      const parts = forwarded
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (parts.length > 0) {
        return normalizeIp(parts[parts.length - 1]);
      }
    }
  }

  return remote !== "unknown" ? remote : socket.id || "unknown";
}
