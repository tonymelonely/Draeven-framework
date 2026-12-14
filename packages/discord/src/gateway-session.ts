/* Draeven Discord: identify, resume, heartbeat, and ready */

import { readDiscordProfile, type DiscordProfile } from "./discord-user.js";
import {
  createHeartbeatPayload,
  createIdentifyPayload,
  createPresencePayload,
  createResumePayload,
  isHeartbeatAck,
  parseGatewayPayload,
  type GatewayPayload,
  type Presence,
} from "./gateway-protocol.js";

export interface ReadyGateway {
  applicationId: string;
  user: DiscordProfile;
}

export interface SessionResume {
  sessionId: string;
  sequence: number | null;
  resumeUrl?: string;
}

const READY_TIMEOUT_MS = 15_000;
const MAX_RECOVER_ATTEMPTS = 8;

export type GatewayPhase = "recovering" | "ready" | "failed";

export interface GatewayRecoveryOptions {
  attempts?: number;
  delayMs?: (attempt: number) => number;
}

/* The socket surface GatewaySession needs. GatewayConnection already provides it. */
export interface GatewaySocket {
  connect(resumeUrl?: string): Promise<{ heartbeat_interval: number }>;
  send(message: string): void;
  close(): Promise<void>;
  onMessage(handler: (message: string) => void): () => void;
  onError(handler: (error: Error) => void): () => void;
}

export class GatewaySession {
  private sequence: number | null = null;
  private sessionId: string | undefined;
  private resumeUrl: string | undefined;
  private applicationId: string | undefined;
  private user: DiscordProfile | undefined;
  private acked = true;
  private closed = false;
  private stopping = false;
  private failing = false;
  private recovering = false;
  private readySettled = false;
  private heartbeat: ReturnType<typeof setTimeout> | undefined;
  private heartbeatInterval = 0;
  private heartbeatGeneration = 0;
  private epoch = 0;
  private listeningEpoch = -1;
  private unbindMessage: (() => void) | undefined;
  private unbindError: (() => void) | undefined;
  private resolveReady: ((ready: ReadyGateway) => void) | undefined;
  private rejectReady: ((error: Error) => void) | undefined;
  private resolveAttempt: (() => void) | undefined;
  private rejectAttempt: ((error: Error) => void) | undefined;
  private resumeNext: boolean | undefined;
  private readonly dispatchHandlers = new Set<(payload: GatewayPayload) => void>();
  private readonly phaseHandlers = new Set<(phase: GatewayPhase) => void>();
  private readonly recovery: {
    attempts: number;
    delayMs: (attempt: number) => number;
  };

  constructor(
    private readonly connection: GatewaySocket,
    private readonly token: string,
    private readonly intents: number,
    private presence: Presence | undefined = undefined,
    recovery?: GatewayRecoveryOptions
  ) {
    const attempts = recovery?.attempts ?? MAX_RECOVER_ATTEMPTS;

    if (!Number.isInteger(attempts) || attempts < 1) {
      throw new Error("[Draeven Discord] Recovery attempts must be a positive integer.");
    }

    this.recovery = {
      attempts,
      delayMs:
        recovery?.delayMs ??
        ((attempt: number) => Math.min(1000 * 2 ** attempt, 30_000)),
    };
  }

  setPresence(presence: Presence): void {
    this.presence = presence;

    if (this.closed || this.stopping) {
      return;
    }

    this.connection.send(JSON.stringify(createPresencePayload(presence)));
  }

  onDispatch(handler: (payload: GatewayPayload) => void): () => void {
    this.dispatchHandlers.add(handler);
    return () => this.dispatchHandlers.delete(handler);
  }

  onPhase(handler: (phase: GatewayPhase) => void): () => void {
    this.phaseHandlers.add(handler);
    return () => this.phaseHandlers.delete(handler);
  }

  resumeState(): SessionResume | undefined {
    if (!this.sessionId) {
      return undefined;
    }

    return {
      sessionId: this.sessionId,
      sequence: this.sequence,
      ...(this.resumeUrl ? { resumeUrl: this.resumeUrl } : {}),
    };
  }

  /* Connect, identify, and resolve when Discord sends Ready. */
  async run(): Promise<ReadyGateway> {
    try {
      const hello = await this.openSocket();
      const ready = new Promise<ReadyGateway>((resolve, reject) => {
        this.resolveReady = resolve;
        this.rejectReady = reject;
      });

      this.heartbeatInterval = hello.heartbeat_interval;
      this.listeningEpoch = this.epoch;
      this.connection.send(
        JSON.stringify(
          createIdentifyPayload(this.token, this.intents, this.presence)
        )
      );
      this.scheduleHeartbeat(hello.heartbeat_interval);

      return await withTimeout(ready, READY_TIMEOUT_MS);
    } catch (error) {
      if (!this.readySettled) {
        this.readySettled = true;
        this.rejectReady?.(
          error instanceof Error
            ? error
            : new Error("[Draeven Discord] Gateway failed.")
        );
      }

      await this.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    this.stopping = true;
    this.listeningEpoch = -1;
    this.failAttempt(new Error("[Draeven Discord] Gateway stopped."));
    await this.shutdownSocket();
    this.closed = true;
  }

  private async shutdownSocket(): Promise<void> {
    this.listeningEpoch = -1;
    this.clearHeartbeat();
    await this.connection.close();
  }

  private scheduleHeartbeat(interval: number): void {
    this.clearHeartbeat();
    const generation = this.heartbeatGeneration;
    const first = Math.floor(Math.random() * interval);

    const tick = () => {
      if (generation !== this.heartbeatGeneration || this.closed || this.stopping) {
        return;
      }

      this.beat();

      if (generation !== this.heartbeatGeneration || this.closed || this.stopping) {
        return;
      }

      this.heartbeat = setTimeout(tick, interval);
    };

    this.heartbeat = setTimeout(tick, first);
  }

  private clearHeartbeat(): void {
    this.heartbeatGeneration += 1;

    if (this.heartbeat !== undefined) {
      clearTimeout(this.heartbeat);
      this.heartbeat = undefined;
    }
  }

  /* A new epoch retires handlers that still belong to the previous socket. */
  private async openSocket(resumeUrl?: string): Promise<{ heartbeat_interval: number }> {
    this.epoch += 1;
    this.listeningEpoch = -1;
    this.unbindMessage?.();
    this.unbindError?.();

    const epoch = this.epoch;
    this.unbindMessage = this.connection.onMessage((message) => {
      if (epoch !== this.epoch || epoch !== this.listeningEpoch || this.stopping) {
        return;
      }

      this.receive(message);
    });
    this.unbindError = this.connection.onError((error) => {
      if (epoch !== this.epoch || this.stopping) {
        return;
      }

      this.fail(error);
    });

    return this.connection.connect(resumeUrl);
  }

  private beat(): void {
    if (this.closed || this.stopping) {
      return;
    }

    if (!this.acked) {
      this.fail(
        new Error("[Draeven Discord] Gateway heartbeat was not acknowledged.")
      );
      return;
    }

    this.acked = false;
    try {
      this.connection.send(
        JSON.stringify(createHeartbeatPayload(this.sequence))
      );
    } catch (error) {
      this.fail(
        error instanceof Error
          ? error
          : new Error("[Draeven Discord] Gateway send failed.")
      );
    }
  }

  private receive(message: string): void {
    let payload: GatewayPayload;

    try {
      payload = parseGatewayPayload(message);
    } catch (error) {
      this.fail(
        error instanceof Error
          ? error
          : new Error("[Draeven Discord] Invalid Gateway payload.")
      );
      return;
    }

    if (typeof payload.s === "number") {
      this.sequence = payload.s;
    }

    if (payload.op === 1) {
      this.acked = true;
      this.beat();
      return;
    }

    if (isHeartbeatAck(payload)) {
      this.acked = true;
      return;
    }

    if (payload.op === 7) {
      this.requestRecover(Boolean(this.sessionId));
      return;
    }

    if (payload.op === 9) {
      const canResume = payload.d === true;
      if (!canResume) {
        this.sessionId = undefined;
        this.resumeUrl = undefined;
        this.sequence = null;
      }
      this.requestRecover(canResume);
      return;
    }

    if (payload.op !== 0) {
      return;
    }

    for (const handler of this.dispatchHandlers) {
      try {
        handler(payload);
      } catch (error) {
        console.error("[Draeven Discord] Dispatch handler failed.", error);
      }
    }

    if (payload.t === "RESUMED") {
      this.markEstablished();
      return;
    }

    if (payload.t !== "READY") {
      return;
    }

    const ready = readReady(payload);

    if (!ready) {
      this.fail(
        new Error("[Draeven Discord] Discord returned an invalid Ready payload.")
      );
      return;
    }

    this.sessionId = ready.sessionId;
    this.resumeUrl = ready.resumeUrl;
    this.applicationId = ready.applicationId;
    this.user = ready.user;

    if (!this.readySettled) {
      this.readySettled = true;
      this.resolveReady?.({
        applicationId: ready.applicationId,
        user: ready.user,
      });
    }

    this.markEstablished();
  }

  private markEstablished(): void {
    const recovering = this.recovering;
    this.recovering = false;
    this.failing = false;

    if (!recovering) {
      return;
    }

    this.succeedAttempt();

    if (!this.stopping) {
      this.emitPhase("ready");
    }
  }

  private requestRecover(tryResume: boolean): void {
    if (this.stopping) {
      return;
    }

    if (this.recovering) {
      this.resumeNext = tryResume;
      this.failAttempt(new Error("[Draeven Discord] Gateway asked to reconnect."));
      return;
    }

    void this.recover(tryResume);
  }

  private fail(error: Error): void {
    if (this.stopping) {
      return;
    }

    if (this.recovering) {
      this.failAttempt(error);
      return;
    }

    if (this.failing) {
      return;
    }

    this.failing = true;

    if (!this.readySettled) {
      this.readySettled = true;
      this.rejectReady?.(error);
      void this.close();
      return;
    }

    console.error("[Draeven Discord] Gateway connection lost.", error);
    void this.recover(Boolean(this.sessionId));
  }

  private succeedAttempt(): void {
    const resolve = this.resolveAttempt;
    this.resolveAttempt = undefined;
    this.rejectAttempt = undefined;
    resolve?.();
  }

  private failAttempt(error: Error): void {
    const reject = this.rejectAttempt;
    this.resolveAttempt = undefined;
    this.rejectAttempt = undefined;
    reject?.(error);
  }

  private async recover(tryResume: boolean): Promise<void> {
    if (this.stopping || this.recovering) {
      return;
    }

    this.recovering = true;
    this.failing = false;
    this.emitPhase("recovering");

    for (let attempt = 0; attempt < this.recovery.attempts; attempt += 1) {
      if (this.stopping) {
        return;
      }

      try {
        await this.shutdownSocket();

        if (this.stopping) {
          return;
        }

        this.closed = false;
        this.acked = true;
        const hello = await this.openSocket(
          tryResume && this.resumeUrl ? this.resumeUrl : undefined
        );

        if (this.stopping) {
          return;
        }

        this.heartbeatInterval = hello.heartbeat_interval;
        const established = new Promise<void>((resolve, reject) => {
          this.resolveAttempt = resolve;
          this.rejectAttempt = reject;
        });
        this.listeningEpoch = this.epoch;

        if (tryResume && this.sessionId) {
          this.connection.send(
            JSON.stringify(
              createResumePayload(this.token, this.sessionId, this.sequence)
            )
          );
        } else {
          this.sessionId = undefined;
          this.connection.send(
            JSON.stringify(
              createIdentifyPayload(this.token, this.intents, this.presence)
            )
          );
        }

        this.scheduleHeartbeat(hello.heartbeat_interval);
        await established;
        return;
      } catch (error) {
        if (this.stopping) {
          return;
        }

        const wait = this.recovery.delayMs(attempt);
        console.error(
          `[Draeven Discord] Gateway recover failed (attempt ${attempt + 1}). Retrying in ${wait}ms.`,
          error
        );

        if (this.resumeNext !== undefined) {
          tryResume = this.resumeNext;
          this.resumeNext = undefined;
        } else {
          tryResume = false;
        }

        if (wait > 0) {
          await sleep(wait);
        }
      }
    }

    this.recovering = false;
    this.stopping = true;
    this.closed = true;
    this.listeningEpoch = -1;
    this.clearHeartbeat();
    console.error("[Draeven Discord] Gateway recover gave up.");
    await this.connection.close();
    this.emitPhase("failed");
  }

  private emitPhase(phase: GatewayPhase): void {
    for (const handler of this.phaseHandlers) {
      try {
        handler(phase);
      } catch (error) {
        console.error("[Draeven Discord] Gateway phase handler failed.", error);
      }
    }
  }
}

function readReady(payload: GatewayPayload):
  | (ReadyGateway & { sessionId: string; resumeUrl?: string })
  | undefined {
  const data = payload.d;

  if (typeof data !== "object" || data === null) {
    return undefined;
  }

  if (!("user" in data) || !("application" in data) || !("session_id" in data)) {
    return undefined;
  }

  const user = readDiscordProfile(data.user);
  const application = data.application;
  const sessionId =
    typeof data.session_id === "string" && data.session_id
      ? data.session_id
      : undefined;
  const resumeUrl =
    "resume_gateway_url" in data &&
    typeof data.resume_gateway_url === "string" &&
    data.resume_gateway_url
      ? data.resume_gateway_url
      : undefined;

  if (
    !user ||
    !sessionId ||
    typeof application !== "object" ||
    application === null ||
    !("id" in application) ||
    typeof application.id !== "string" ||
    !application.id
  ) {
    return undefined;
  }

  return {
    applicationId: application.id,
    user,
    sessionId,
    ...(resumeUrl ? { resumeUrl } : {}),
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(new Error("[Draeven Discord] Timed out waiting for Ready."));
    }, timeoutMs);

    promise.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(error);
      }
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
