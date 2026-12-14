/* Draeven Discord: gateway session lifecycle without a live Discord connection. */

import { afterEach, expect, test, vi } from "vitest";
import { GatewaySession, type GatewaySocket } from "./gateway-session.js";

interface SentPayload {
  op?: number;
  d?: unknown;
}

class FakeSocket implements GatewaySocket {
  readonly messageHistory: Array<(message: string) => void> = [];
  readonly errorHistory: Array<(error: Error) => void> = [];
  readonly sends: SentPayload[] = [];
  connectCount = 0;
  closeCount = 0;
  failConnect = false;
  private readonly messages = new Set<(message: string) => void>();
  private readonly errors = new Set<(error: Error) => void>();

  async connect(): Promise<{ heartbeat_interval: number }> {
    this.connectCount += 1;

    if (this.failConnect) {
      throw new Error("connect failed");
    }

    return { heartbeat_interval: 1_000 };
  }

  send(message: string): void {
    const payload = JSON.parse(message) as SentPayload;
    this.sends.push(payload);

    if (payload.op === 2) {
      this.emit(readyPayload(this.sends.filter((item) => item.op === 2).length));
    }

    if (payload.op === 6) {
      this.emit({ op: 0, t: "RESUMED", s: 4, d: {} });
    }

    if (payload.op === 1 && this.ackHeartbeats) {
      this.emit({ op: 11 });
    }
  }

  ackHeartbeats = true;

  async close(): Promise<void> {
    this.closeCount += 1;
  }

  onMessage(handler: (message: string) => void): () => void {
    this.messageHistory.push(handler);
    this.messages.add(handler);
    return () => this.messages.delete(handler);
  }

  onError(handler: (error: Error) => void): () => void {
    this.errorHistory.push(handler);
    this.errors.add(handler);
    return () => this.errors.delete(handler);
  }

  emit(payload: unknown): void {
    const message = JSON.stringify(payload);

    for (const handler of this.messages) {
      handler(message);
    }
  }

  fail(error: Error): void {
    for (const handler of this.errors) {
      handler(error);
    }
  }
}

function readyPayload(identifyCount: number): unknown {
  return {
    op: 0,
    t: "READY",
    s: identifyCount,
    d: {
      session_id: identifyCount === 1 ? "session-1" : "session-2",
      resume_gateway_url: "wss://gateway.discord.gg",
      user: { id: "100", username: "draeven", global_name: "Draeven", bot: true },
      application: { id: "100" },
    },
  };
}

function useGatewayTimers(): void {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
}

async function advanceUntil(done: () => boolean): Promise<void> {
  for (let step = 0; step < 10 && !done(); step += 1) {
    await vi.advanceTimersByTimeAsync(1_000);
  }

  if (!done()) {
    throw new Error("Timed out advancing gateway timers.");
  }
}

async function flushUntil(done: () => boolean): Promise<void> {
  for (let step = 0; step < 20 && !done(); step += 1) {
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
  }

  if (!done()) {
    throw new Error("Timed out waiting for the gateway session.");
  }
}

let socket: FakeSocket | undefined;
let session: GatewaySession | undefined;

afterEach(async () => {
  await session?.close();
  session = undefined;
  socket = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("a successful identify resolves and heartbeat acknowledgements keep the session ready", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  const phases: string[] = [];
  session = new GatewaySession(socket, "token", 0);
  session.onPhase((phase) => phases.push(phase));

  await session.run();

  expect(session.resumeState()?.sessionId).toBe("session-1");
  expect(phases).toEqual([]);

  await advanceUntil(() => socket!.sends.filter((payload) => payload.op === 1).length >= 2);

  expect(socket.sends.filter((payload) => payload.op === 1).length).toBeGreaterThanOrEqual(2);
  expect(phases).not.toContain("recovering");
});

test("a missed heartbeat acknowledgement starts recovery", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  const phases: string[] = [];
  session = new GatewaySession(socket, "token", 0, undefined, {
    attempts: 1,
    delayMs: () => 0,
  });
  session.onPhase((phase) => phases.push(phase));
  await session.run();

  socket.ackHeartbeats = false;
  socket.failConnect = true;
  await advanceUntil(() => phases.includes("failed"));

  expect(phases[0]).toBe("recovering");
  expect(phases.at(-1)).toBe("failed");
  expect(session.resumeState()?.sessionId).toBe("session-1");
});

test("opcode 7 resumes and only then reports ready", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  const phases: string[] = [];
  session = new GatewaySession(socket, "token", 0);
  session.onPhase((phase) => phases.push(phase));
  await session.run();

  socket.emit({ op: 7 });
  expect(phases).toEqual(["recovering"]);
  await flushUntil(() => phases.at(-1) === "ready");

  expect(socket.sends.some((payload) => payload.op === 6)).toBe(true);
  expect(session.resumeState()).toMatchObject({ sessionId: "session-1", sequence: 4 });
});

test("opcode 9 without a resumable session identifies again", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  const phases: string[] = [];
  session = new GatewaySession(socket, "token", 0);
  session.onPhase((phase) => phases.push(phase));
  await session.run();

  socket.emit({ op: 9, d: false });
  expect(phases).toEqual(["recovering"]);
  await flushUntil(() => phases.at(-1) === "ready");

  expect(socket.sends.filter((payload) => payload.op === 2)).toHaveLength(2);
  expect(session.resumeState()?.sessionId).toBe("session-2");
});

test("exhausting recovery reports failed", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  const phases: string[] = [];
  session = new GatewaySession(socket, "token", 0, undefined, {
    attempts: 2,
    delayMs: () => 0,
  });
  session.onPhase((phase) => phases.push(phase));
  await session.run();
  socket.failConnect = true;

  socket.fail(new Error("socket closed"));
  await flushUntil(() => phases.includes("failed"));

  expect(phases).toEqual(["recovering", "failed"]);
  expect(socket.connectCount).toBe(3);
});

test("a stopped session does not recover", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  const phases: string[] = [];
  session = new GatewaySession(socket, "token", 0);
  session.onPhase((phase) => phases.push(phase));
  await session.run();
  const connects = socket.connectCount;

  await session.close();
  socket.emit({ op: 7 });
  socket.fail(new Error("late close"));
  await vi.advanceTimersByTimeAsync(5_000);

  expect(socket.connectCount).toBe(connects);
  expect(phases).toEqual([]);
  expect(socket.sends.filter((payload) => payload.op === 1).length).toBe(0);
});

test("an old socket callback cannot replace the current session", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  const phases: string[] = [];
  session = new GatewaySession(socket, "token", 0);
  session.onPhase((phase) => phases.push(phase));
  await session.run();
  const stale = socket.messageHistory[0];
  const staleError = socket.errorHistory[0];
  expect(stale).toBeTypeOf("function");

  socket.emit({ op: 7 });
  await flushUntil(() => socket!.connectCount === 2 && phases.at(-1) === "ready");

  stale?.(
    JSON.stringify({
      op: 0,
      t: "READY",
      s: 99,
      d: {
        session_id: "stale-session",
        user: { id: "100", username: "draeven", bot: true },
        application: { id: "100" },
      },
    })
  );
  staleError?.(new Error("stale socket"));
  await vi.advanceTimersByTimeAsync(0);

  expect(session.resumeState()?.sessionId).toBe("session-1");
  expect(socket.connectCount).toBe(2);
  expect(phases).toEqual(["recovering", "ready"]);
});

test("heartbeat timers do not fire after shutdown", async () => {
  useGatewayTimers();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  socket = new FakeSocket();
  session = new GatewaySession(socket, "token", 0);
  await session.run();
  await session.close();
  const sent = socket.sends.length;

  await vi.advanceTimersByTimeAsync(30_000);

  expect(socket.sends.length).toBe(sent);
  expect(socket.connectCount).toBe(1);
});
