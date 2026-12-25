// A minimal Language Server Protocol client (JSON-RPC over stdio), enough to drive `lake serve`.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout | null;
}

export class LspClient {
  private proc: ChildProcessWithoutNullStreams;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private exited = false;
  private stderrTail = "";
  onNotification: (method: string, params: any) => void = () => {};
  onExit: (message: string) => void = () => {};

  constructor(command: string, args: string[], cwd: string) {
    this.proc = spawn(command, args, { cwd, windowsHide: true, stdio: "pipe" });
    this.proc.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-4000);
    });
    const fail = (message: string) => {
      if (this.exited) return;
      this.exited = true;
      for (const p of this.pending.values()) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new Error(message));
      }
      this.pending.clear();
      this.onExit(message);
    };
    this.proc.on("error", (err) => fail(`Lean server failed to start: ${err.message}`));
    this.proc.on("exit", (code) =>
      fail(`Lean server exited (code ${code})${this.stderrTail ? `: ${this.stderrTail.trim().slice(-1000)}` : ""}`),
    );
  }

  get alive(): boolean {
    return !this.exited;
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = 0): Promise<T> {
    if (this.exited) return Promise.reject(new Error("Lean server is not running"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new TimeoutError(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
            }, timeoutMs)
          : null;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.exited) this.send({ jsonrpc: "2.0", method, params });
  }

  dispose(): void {
    if (this.exited) return;
    const kill = setTimeout(() => {
      if (!this.exited) this.proc.kill();
    }, 4000);
    kill.unref();
    this.request("shutdown", null, 2000)
      .catch(() => undefined)
      .finally(() => {
        this.notify("exit", null);
        this.proc.stdin.end();
      });
  }

  private send(msg: unknown) {
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.proc.stdin.write(body);
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const len = Number(m[1]);
      if (this.buffer.length < headerEnd + 4 + len) return;
      const body = this.buffer.subarray(headerEnd + 4, headerEnd + 4 + len).toString("utf8");
      this.buffer = this.buffer.subarray(headerEnd + 4 + len);
      let msg: any;
      try {
        msg = JSON.parse(body);
      } catch {
        continue;
      }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: any) {
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message ?? "LSP error"));
      else p.resolve(msg.result);
    } else if (msg.id !== undefined && msg.method) {
      // Server-to-client request (e.g. client/registerCapability): acknowledge it.
      this.send({ jsonrpc: "2.0", id: msg.id, result: null });
    } else if (msg.method) {
      this.onNotification(msg.method, msg.params);
    }
  }
}

export class TimeoutError extends Error {}
