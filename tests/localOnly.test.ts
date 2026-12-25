// Which requests the server answers: only this computer's own pages and programs may use the app.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import express from "express";
import { localOnly } from "../server/localOnly.ts";

test("other sites' names and pages are refused, before the app sees the request", async () => {
  let reached = 0;
  const app = express();
  app.use(localOnly);
  app.use((_req, res) => void (reached++, res.json({ ok: true })));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as AddressInfo;
  const ask = (headers: http.OutgoingHttpHeaders) =>
    new Promise<number>((resolve, reject) => {
      http.request({ host: "127.0.0.1", port, method: "POST", headers }, (res) => (res.resume(), resolve(res.statusCode!))).on("error", reject).end();
    });
  try {
    const allowed = [{ host: `localhost:${port}` }, { host: `127.0.0.1:${port}` }, { host: `[::1]:${port}` }, { host: "localhost:5173", origin: "http://localhost:5173" }];
    for (const h of allowed) assert.equal(await ask(h), 200, JSON.stringify(h));
    assert.equal(reached, allowed.length);
    for (const h of [
      { host: "evil.example" }, // a name pointed at this computer
      { host: "localhost.evil.example" },
      { host: `localhost:${port}`, origin: "https://evil.example" },
      { host: `localhost:${port}`, origin: "http://localhost.evil.example" },
      { host: `localhost:${port}`, origin: "null" }, // a sandboxed page
    ])
      assert.equal(await ask(h), 403, JSON.stringify(h));
    assert.equal(reached, allowed.length);
  } finally {
    server.close();
  }
});
