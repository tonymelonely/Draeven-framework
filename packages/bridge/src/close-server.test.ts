import { createServer, type ServerResponse } from "node:http";
import { expect, test } from "vitest";
import { closeHttpServer } from "./close-server.js";

test("closeHttpServer ends an open keep-alive response", async () => {
  const open = new Set<ServerResponse>();
  const server = createServer((_req, res) => {
    open.add(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    res.write(": open\n\n");
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  const pending = fetch(`http://127.0.0.1:${port}/`);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("stream did not open")), 2000);
    const check = () => {
      if (open.size > 0) {
        clearTimeout(timer);
        resolve();
        return;
      }
      setImmediate(check);
    };
    check();
  });

  const started = Date.now();
  await closeHttpServer(server, open);
  expect(Date.now() - started).toBeLessThan(1500);
  await pending.catch(() => undefined);
});
