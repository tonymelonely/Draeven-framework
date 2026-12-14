import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { access } from "node:fs/promises";
import { afterEach, expect, test } from "vitest";
import { claimAlone } from "./alone.js";
import {
  attachConsoleStop,
  isStopCommand,
  onShutdown,
  resetShutdownState,
  type ConsoleStopInput,
} from "./console-stop.js";

afterEach(() => {
  resetShutdownState();
});

function ttyInput(): PassThrough & ConsoleStopInput {
  const input = new PassThrough() as PassThrough & ConsoleStopInput;
  Object.defineProperty(input, "isTTY", { value: true });
  return input;
}

function flush(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(() => setImmediate(resolve));
  });
}

test("isStopCommand accepts only a full stop line", () => {
  expect(isStopCommand("stop")).toBe(true);
  expect(isStopCommand(" STOP ")).toBe(true);
  expect(isStopCommand("Stop")).toBe(true);
  expect(isStopCommand("please stop now")).toBe(false);
  expect(isStopCommand("stopping")).toBe(false);
  expect(isStopCommand("")).toBe(false);
});

test("stop and STOP each run shutdown once", async () => {
  const input = ttyInput();
  let calls = 0;
  const done = attachConsoleStop({
    input,
    output: new PassThrough(),
    interactive: true,
    log() {},
    onStop: async () => {
      calls += 1;
    },
  });

  input.write("stop\n");
  await flush();
  input.write(" STOP \n");
  await flush();
  expect(calls).toBe(1);
  done.dispose();
});

test("unknown lines do not shut down", async () => {
  const input = ttyInput();
  let calls = 0;
  const done = attachConsoleStop({
    input,
    output: new PassThrough(),
    interactive: true,
    log() {},
    onStop: async () => {
      calls += 1;
    },
  });

  input.write("please stop now\n");
  input.write("status\n");
  await flush();
  expect(calls).toBe(0);
  input.write("stop\n");
  await flush();
  expect(calls).toBe(1);
  done.dispose();
});

test("SIGINT and SIGTERM use the same shutdown route", async () => {
  const signals = new EventEmitter();
  const logs: string[] = [];
  let calls = 0;
  const done = attachConsoleStop({
    input: new PassThrough(),
    signals,
    interactive: false,
    log: (message) => logs.push(message),
    onStop: async () => {
      calls += 1;
    },
  });

  signals.emit("SIGINT");
  await flush();
  signals.emit("SIGTERM");
  await flush();
  expect(calls).toBe(1);
  expect(logs).toEqual(["[Draeven] Stopping gracefully..."]);
  expect(signals.listenerCount("SIGINT")).toBe(0);
  expect(signals.listenerCount("SIGTERM")).toBe(0);
  done.dispose();
});

test("non-TTY input does not install a line listener", async () => {
  const input = new PassThrough();
  const signals = new EventEmitter();
  let calls = 0;
  const done = attachConsoleStop({
    input,
    signals,
    log() {},
    onStop: async () => {
      calls += 1;
    },
  });

  expect(done.interactive).toBe(false);
  input.write("stop\n");
  await flush();
  expect(calls).toBe(0);
  expect(signals.listenerCount("SIGTERM")).toBe(1);
  done.dispose();
  expect(signals.listenerCount("SIGTERM")).toBe(0);
});

test("a second registration does not add listeners", async () => {
  const signals = new EventEmitter();
  const input = ttyInput();
  const order: string[] = [];
  const codes: number[] = [];

  onShutdown(async () => {
    order.push("bot");
  }, {
    input,
    output: new PassThrough(),
    signals,
    console: true,
    log() {},
    exit: (code) => codes.push(code),
  });
  onShutdown(async () => {
    order.push("desk");
  });

  expect(signals.listenerCount("SIGINT")).toBe(1);
  expect(signals.listenerCount("SIGTERM")).toBe(1);

  signals.emit("SIGINT");
  await flush();
  signals.emit("SIGTERM");
  await flush();

  expect(order).toEqual(["desk", "bot"]);
  expect(codes).toEqual([0]);
  expect(signals.listenerCount("SIGINT")).toBe(0);
});

test("console: false ignores a stop line and still handles SIGTERM", async () => {
  const input = ttyInput();
  const signals = new EventEmitter();
  let calls = 0;

  onShutdown(async () => {
    calls += 1;
  }, {
    input,
    output: new PassThrough(),
    signals,
    console: false,
    log() {},
    exit() {},
  });

  input.write("stop\n");
  await flush();
  expect(calls).toBe(0);
  signals.emit("SIGTERM");
  await flush();
  expect(calls).toBe(1);
});

test("typed stop exits 0 after cleanup and drops listeners", async () => {
  const input = ttyInput();
  const signals = new EventEmitter();
  const logs: string[] = [];
  let calls = 0;
  let code = -1;

  onShutdown(async () => {
    calls += 1;
  }, {
    input,
    output: new PassThrough(),
    signals,
    console: true,
    log: (message) => logs.push(message),
    exit: (status) => {
      code = status;
    },
  });

  input.write("please stop now\n");
  await flush();
  expect(calls).toBe(0);

  input.write("stop\n");
  input.write("stop\n");
  await flush();

  expect(calls).toBe(1);
  expect(code).toBe(0);
  expect(logs).toContain("[Draeven] Stopping gracefully...");
  expect(signals.listenerCount("SIGINT")).toBe(0);
  input.write("stop\n");
  await flush();
  expect(calls).toBe(1);
});

test("a hung cleanup still exits and can then settle", async () => {
  const signals = new EventEmitter();
  let release: () => void = () => undefined;
  const hung = new Promise<void>((resolve) => {
    release = resolve;
  });
  let code = -1;

  onShutdown(() => hung, {
    input: new PassThrough(),
    signals,
    console: false,
    log() {},
    forceAfterMs: 20,
    exit: (status) => {
      code = status;
    },
  });

  signals.emit("SIGINT");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("force exit did not run")), 500);
    const check = () => {
      if (code === 0) {
        clearTimeout(timer);
        resolve();
        return;
      }
      setImmediate(check);
    };
    check();
  });

  expect(code).toBe(0);
  release();
  await hung;
});

test("shutdown releases the alone lock once", async () => {
  const root = await mkdtemp(join(tmpdir(), "draeven-stop-"));
  const signals = new EventEmitter();
  const lock = await claimAlone({
    mode: true,
    root,
    listPids: async () => [],
  });
  let releases = 0;
  let finished!: () => void;
  const released = new Promise<void>((resolve) => {
    finished = resolve;
  });

  try {
    onShutdown(async () => {
      releases += 1;
      await lock.release();
      finished();
    }, {
      input: new PassThrough(),
      signals,
      console: false,
      log() {},
      exit() {},
    });

    signals.emit("SIGTERM");
    signals.emit("SIGTERM");
    await released;
    expect(releases).toBe(1);
    await expect(access(join(root, ".draeven.pid"))).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unregister removes listeners without exiting", () => {
  const signals = new EventEmitter();
  let calls = 0;
  const codes: number[] = [];
  const unregister = onShutdown(async () => {
    calls += 1;
  }, {
    input: new PassThrough(),
    signals,
    console: false,
    log() {},
    exit: (code) => codes.push(code),
  });

  unregister();
  signals.emit("SIGINT");
  expect(calls).toBe(0);
  expect(codes).toEqual([]);
  expect(signals.listenerCount("SIGINT")).toBe(0);
});
