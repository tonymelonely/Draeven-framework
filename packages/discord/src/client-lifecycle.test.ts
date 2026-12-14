/* Draeven Discord: client status follows the gateway session. */

import { afterEach, expect, test } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { DiscordClient, type DiscordClientStatus } from "./index.js";

let server: WebSocketServer | undefined;

afterEach(async () => {
  if (!server) {
    return;
  }

  const current = server;
  server = undefined;

  for (const socket of current.clients) {
    socket.terminate();
  }

  await new Promise<void>((resolve, reject) => {
    current.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
});

async function listen(): Promise<{ port: number; url: string }> {
  server = new WebSocketServer({ port: 0 });

  await new Promise<void>((resolve) => {
    server!.once("listening", resolve);
  });

  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP server address.");
  }

  return { port: address.port, url: `ws://127.0.0.1:${address.port}` };
}

async function closedPort(): Promise<number> {
  const probe = new WebSocketServer({ port: 0 });

  await new Promise<void>((resolve) => {
    probe.once("listening", resolve);
  });

  const address = probe.address();

  if (!address || typeof address === "string") {
    throw new Error("Expected a TCP server address.");
  }

  await new Promise<void>((resolve, reject) => {
    probe.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });

  return address.port;
}

function hello(interval = 60_000): string {
  return JSON.stringify({ op: 10, d: { heartbeat_interval: interval } });
}

function ready(url: string, sessionId = "session-1"): string {
  return JSON.stringify({
    op: 0,
    t: "READY",
    s: 1,
    d: {
      session_id: sessionId,
      resume_gateway_url: url,
      user: { id: "100", username: "draeven", global_name: "Draeven", bot: true },
      application: { id: "100" },
    },
  });
}

function resumed(): string {
  return JSON.stringify({ op: 0, t: "RESUMED", s: 2, d: {} });
}

function script(url: string, holdHello = false, resumeUrl = url): {
  release: () => void;
  opcodes: number[];
} {
  const opcodes: number[] = [];
  let release = (): void => undefined;
  const gate = holdHello
    ? new Promise<void>((resolve) => {
        release = () => resolve();
      })
    : Promise.resolve();

  server!.on("connection", (socket) => {
    socket.on("error", () => undefined);

    void gate.then(() => {
      if (socket.readyState === socket.OPEN) {
        socket.send(hello());
      }
    });

    socket.on("message", (data) => {
      const payload = JSON.parse(data.toString()) as { op?: number };

      if (typeof payload.op === "number") {
        opcodes.push(payload.op);
      }

      if (payload.op === 1) {
        socket.send(JSON.stringify({ op: 11 }));
      }

      if (payload.op === 2) {
        socket.send(ready(resumeUrl));
      }

      if (payload.op === 6) {
        socket.send(resumed());
      }
    });
  });

  return { release, opcodes };
}

function statusReached(
  client: DiscordClient,
  seen: readonly DiscordClientStatus[],
  status: DiscordClientStatus,
  from = 0
): Promise<void> {
  const found = () =>
    seen.findIndex((item, index) => index >= from && item === status) !== -1;

  if (found()) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`Timed out waiting for ${status}. Saw ${seen.join(", ")}`));
    }, 5_000);

    const stop = client.onStatus(() => {
      if (!found()) {
        return;
      }

      clearTimeout(timer);
      stop();
      resolve();
    });
  });
}

test("moves from initializing to connecting, then ready", async () => {
  const { url } = await listen();
  const { release } = script(url, true);
  const client = new DiscordClient({
    token: "test-token",
    gatewayUrlOverride: url,
    allowInsecureForTests: true,
  });
  const seen: DiscordClientStatus[] = [];
  client.onStatus((status) => seen.push(status));

  const pending = client.start();

  expect(seen).toEqual(["initializing", "connecting"]);
  expect(client.getStatus()).toBe("connecting");

  release();
  await pending;

  expect(client.getStatus()).toBe("ready");
  expect(seen).toEqual(["initializing", "connecting", "ready"]);
  await client.stop();
  expect(client.getStatus()).toBe("stopped");
});

test("a reconnect leaves ready until resume completes", async () => {
  const { url } = await listen();
  const { opcodes } = script(url);
  const client = new DiscordClient({
    token: "test-token",
    gatewayUrlOverride: url,
    allowInsecureForTests: true,
  });
  const seen: DiscordClientStatus[] = [];
  client.onStatus((status) => seen.push(status));
  await client.start();

  const socket = [...server!.clients][0] as WebSocket;
  socket.send(JSON.stringify({ op: 7 }));
  await statusReached(client, seen, "recovering");
  const recoveringAt = seen.lastIndexOf("recovering");
  await statusReached(client, seen, "ready", recoveringAt);

  expect(client.getStatus()).toBe("ready");
  expect(recoveringAt).toBeGreaterThan(seen.indexOf("ready"));
  expect(opcodes.filter((op) => op === 6)).toHaveLength(1);
  expect(opcodes.filter((op) => op === 2)).toHaveLength(1);
  await client.stop();
});

test("an invalid session identifies again and returns to ready", async () => {
  const { url } = await listen();
  const { opcodes } = script(url);
  const client = new DiscordClient({
    token: "test-token",
    gatewayUrlOverride: url,
    allowInsecureForTests: true,
  });
  const seen: DiscordClientStatus[] = [];
  client.onStatus((status) => seen.push(status));
  await client.start();

  const socket = [...server!.clients][0] as WebSocket;
  socket.send(JSON.stringify({ op: 9, d: false }));
  await statusReached(client, seen, "recovering");
  await statusReached(client, seen, "ready", seen.lastIndexOf("recovering"));

  expect(client.getStatus()).toBe("ready");
  expect(opcodes.filter((op) => op === 2)).toHaveLength(2);
  expect(opcodes.filter((op) => op === 6)).toHaveLength(0);
  await client.stop();
  expect(client.getStatus()).toBe("stopped");
});

test("a stopped client does not become ready again", async () => {
  const { url } = await listen();
  let connections = 0;
  server!.on("connection", () => {
    connections += 1;
  });
  script(url);
  const client = new DiscordClient({
    token: "test-token",
    gatewayUrlOverride: url,
    allowInsecureForTests: true,
  });
  await client.start();
  expect(connections).toBe(1);

  const socket = [...server!.clients][0] as WebSocket;
  await client.stop();

  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify({ op: 7 }));
    socket.send(ready(url, "later"));
  }

  expect(connections).toBe(1);
  expect(client.getStatus()).toBe("stopped");
});

test("a failed recovery reports failed instead of ready", async () => {
  const { url } = await listen();
  const dead = await closedPort();
  script(url, false, `ws://127.0.0.1:${dead}`);
  const client = new DiscordClient({
    token: "test-token",
    gatewayUrlOverride: url,
    allowInsecureForTests: true,
    recovery: { attempts: 1, delayMs: () => 0 },
  });
  const seen: DiscordClientStatus[] = [];
  client.onStatus((status) => seen.push(status));
  await client.start();

  const socket = [...server!.clients][0] as WebSocket;
  socket.send(JSON.stringify({ op: 7 }));

  await statusReached(client, seen, "failed");
  expect(client.getStatus()).toBe("failed");
  expect(seen).toContain("recovering");
  await expect(Promise.resolve().then(() => client.readyUser())).rejects.toThrow(
    "not ready"
  );
});
