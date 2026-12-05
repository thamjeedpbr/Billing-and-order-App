/* eslint-disable @typescript-eslint/no-require-imports -- plain CommonJS entry, run by node as is */
// The desktop app server's entry (docs/18 §7h), copied next to Next's standalone server.js by `pnpm build:desktop`.
// The shop PC must know which address a request really came from (is it this PC itself, or a device on the Wi-Fi?).
// Next fills x-forwarded-for from the socket only when a request doesn't bring its own, so anyone on the Wi-Fi could
// claim to be 127.0.0.1. Here every request gets x-bo-peer = the socket's address, overwriting whatever was sent.
/* eslint-disable @typescript-eslint/no-require-imports -- plain CommonJS run by node next to server.js, never bundled */
"use strict";
const http = require("node:http");
const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, req, ...rest) {
  if (event === "request" && req && req.headers) req.headers["x-bo-peer"] = (req.socket && req.socket.remoteAddress) || "";
  return emit.call(this, event, req, ...rest);
};
require("./server.js");
