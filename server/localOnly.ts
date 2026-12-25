// The app holds your work and your API key's use, so only this machine's own pages and programs may call
// it: a request must be addressed to localhost (no other site's name pointed here), and one a web page
// sends must come from a page on this machine.
import type { NextFunction, Request, Response } from "express";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const hostOf = (h: string | undefined) => (h ?? "").replace(/:\d+$/, "").toLowerCase();

function isLocalPage(origin: string): boolean {
  try {
    return LOCAL.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false; // "null", which sandboxed pages send
  }
}

export function localOnly(req: Request, res: Response, next: NextFunction): void {
  const { origin, host } = req.headers;
  if (!LOCAL.has(hostOf(host)) || (origin !== undefined && !isLocalPage(origin))) {
    res.status(403).json({ error: "Only pages on this computer can use the app." });
    return;
  }
  next();
}
