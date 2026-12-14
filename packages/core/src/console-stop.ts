/* One graceful shutdown path for `stop`, Ctrl+C, and SIGTERM. */

import { createInterface, type Interface } from "node:readline";
import type { Readable, Writable } from "node:stream";

/** `tty` (default) reads stdin only when it is a terminal. `false` leaves stdin to the host. */
export type ConsoleMode = boolean | "tty";

export interface ConsoleStopInput {
  isTTY?: boolean;
  unref?: () => void;
}

export interface ConsoleStopIO {
  input: Readable & ConsoleStopInput;
  output?: Writable;
  signals?: NodeJS.EventEmitter;
  /** When omitted, follow `input.isTTY`. */
  interactive?: boolean;
  log?: (message: string) => void;
  onStop: () => void | Promise<void>;
}

export interface ConsoleStopController {
  requestStop(): Promise<void>;
  dispose(): void;
  readonly interactive: boolean;
}

const STOP_LOG = "[Draeven] Stopping gracefully...";

/** Full line only. `stop`, ` STOP `, and `Stop` match. `please stop now` does not. */
export function isStopCommand(line: string): boolean {
  return line.trim().toLowerCase() === "stop";
}

/**
 * Listen for a `stop` line and for SIGINT / SIGTERM.
 * Callers own process exit. Repeated requests share one run.
 */
export function attachConsoleStop(io: ConsoleStopIO): ConsoleStopController {
  const log = io.log ?? ((message: string) => console.log(message));
  const interactive = io.interactive ?? Boolean(io.input.isTTY);
  let rl: Interface | undefined;
  let result: Promise<void> | undefined;
  let disposed = false;

  const onSignal = () => {
    void requestStop();
  };

  if (interactive) {
    rl = createInterface({
      input: io.input,
      output: io.output,
      terminal: Boolean(io.input.isTTY),
    });
    rl.on("line", (line) => {
      if (isStopCommand(line)) {
        void requestStop();
      }
    });
    io.input.unref?.();
  }

  io.signals?.on("SIGINT", onSignal);
  io.signals?.on("SIGTERM", onSignal);

  function dispose(): void {
    if (disposed) {
      return;
    }

    disposed = true;
    rl?.close();
    rl = undefined;
    io.signals?.off("SIGINT", onSignal);
    io.signals?.off("SIGTERM", onSignal);
  }

  function requestStop(): Promise<void> {
    if (result) {
      return result;
    }

    log(STOP_LOG);
    result = Promise.resolve()
      .then(() => io.onStop())
      .finally(() => {
        dispose();
      });
    return result;
  }

  return {
    requestStop,
    dispose,
    get interactive() {
      return interactive;
    },
  };
}

export interface ShutdownOptions {
  console?: ConsoleMode;
  input?: Readable & ConsoleStopInput;
  output?: Writable;
  signals?: NodeJS.EventEmitter;
  log?: (message: string) => void;
  /** Defaults to `process.exit`. Tests pass a stub. */
  exit?: (code: number) => void;
  /** Force exit if cleanup does not finish. Default 4000ms. */
  forceAfterMs?: number;
}

type ShutdownTask = () => void | Promise<void>;

let tasks: ShutdownTask[] = [];
let controller: ConsoleStopController | undefined;
let running = false;
let forceTimer: ReturnType<typeof setTimeout> | undefined;

function wantsInteractive(mode: ConsoleMode | undefined, input: ConsoleStopInput): boolean {
  const resolved =
    mode ??
    (process.env.VITEST || process.env.NODE_TEST_CONTEXT ? false : "tty");

  if (resolved === false) {
    return false;
  }

  if (resolved === true) {
    return true;
  }

  return Boolean(input.isTTY);
}

function detachController(): void {
  controller?.dispose();
  controller = undefined;
}

async function runTasks(exit: (code: number) => void, forceAfterMs: number): Promise<void> {
  if (running) {
    return;
  }

  running = true;
  const pending = tasks.splice(0, tasks.length);
  let finished = false;
  forceTimer = setTimeout(() => {
    if (finished) {
      return;
    }

    finished = true;
    exit(0);
  }, forceAfterMs);

  try {
    for (const task of pending.reverse()) {
      await task();
    }
  } catch (error) {
    console.error("[Draeven] Shutdown failed.", error);
  } finally {
    if (forceTimer) {
      clearTimeout(forceTimer);
      forceTimer = undefined;
    }

    detachController();

    if (!finished) {
      finished = true;
      exit(0);
    }

    running = false;
  }
}

/**
 * Register cleanup on the process-wide stop path.
 * The first call installs stdin (when interactive) plus SIGINT and SIGTERM.
 * Later calls only add cleanup, so hot-reload and a second `Start()` do not
 * stack listeners. The returned function removes this task and, when it was
 * the last one, the listeners.
 *
 * `console: false` opts out of stdin. Signals still shut down.
 * A normal manual stop exits 0 after cleanup. A 4s timer exits only if
 * cleanup does not finish (open sockets).
 */
export function onShutdown(task: ShutdownTask, options: ShutdownOptions = {}): () => void {
  const wrapped: ShutdownTask = () => task();
  tasks.push(wrapped);

  if (!controller) {
    const input = options.input ?? process.stdin;
    const signals = options.signals ?? process;
    const exit = options.exit ?? ((code: number) => process.exit(code));
    const interactive = wantsInteractive(options.console, input);

    if (interactive) {
      (options.log ?? ((message: string) => console.log(message)))(
        "[Draeven] Type stop and press Enter to shut down."
      );
    }

    controller = attachConsoleStop({
      input,
      ...(options.output ? { output: options.output } : {}),
      signals,
      interactive,
      ...(options.log ? { log: options.log } : {}),
      onStop: () => runTasks(exit, options.forceAfterMs ?? 4000),
    });
  }

  return () => {
    const index = tasks.indexOf(wrapped);
    if (index >= 0) {
      tasks.splice(index, 1);
    }

    if (tasks.length === 0 && !running) {
      detachController();
    }
  };
}

/** Test-only. Drops listeners and pending tasks. */
export function resetShutdownState(): void {
  if (forceTimer) {
    clearTimeout(forceTimer);
    forceTimer = undefined;
  }

  tasks = [];
  running = false;
  detachController();
}
