/**
 * A turn's inactivity watchdog (docs/proposals/durable-runs.md, the activity heartbeat): an attempt whose CLI says
 * nothing for `ServerLimits.turnHeartbeatMinutes` is taken for hung, stopped, and left to the turn's retries, rather
 * than holding the conversation for the turn's whole time limit. Any event of the CLI's counts, and any output of its
 * process, parsed or not (`withOutputActivity()`, `alive()`). It never fires while
 * a tool call of the CLI's is under way (a command, a build, a subagent, which run as long as they run and tell
 * nothing meanwhile), nor while an approval or a browser hand-over waits for the user (`heartbeatExpired()`).
 */
import { heartbeatExpired } from '../shared/durable';

export interface TurnHeartbeatOptions {
  /** The silence allowed, in ms; 0: never. */
  heartbeatMs: number;
  now?: () => number;
}

/** The longest a single `setTimeout` is asked for: Node's cap is about 24.8 days. */
const MAX_TIMER_MS = 60 * 60_000;

export class TurnHeartbeat {
  private readonly controller = new AbortController();
  private readonly now: () => number;
  private readonly heartbeatMs: number;
  private lastEventAt: number;
  /** The tool calls under way, by id; and those that ended (a CLI that tells a call's start again after its end). */
  private readonly tools = new Set<string>();
  private readonly ended = new Set<string>();
  private waiting = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private expired = false;
  private disposed = false;

  constructor(opts: TurnHeartbeatOptions) {
    this.now = opts.now ?? Date.now;
    this.heartbeatMs = Math.max(0, opts.heartbeatMs);
    this.lastEventAt = this.now();
    this.arm();
  }

  /** Aborts when the CLI is taken for hung. */
  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** The watchdog stopped the attempt. */
  get timedOut(): boolean {
    return this.expired;
  }

  /**
   * An event of the CLI's, a sign of life as any output is (`alive()`); a tool call's start and end are told with their
   * id, and the timer is set again only when one starts or ends a call under way. A start told again for a call that
   * ended (Copilot sends one) is only a sign of life: never a call under way that nothing ends, which would keep the
   * watchdog from ever firing.
   */
  beat(tool?: { start: string } | { end: string }): void {
    if (this.disposed || this.expired) return;
    this.alive();
    if (!tool) return;
    if ('start' in tool) {
      if (this.ended.has(tool.start) || this.tools.has(tool.start)) return;
      this.tools.add(tool.start);
    } else {
      // Ended, also when its start was never told (or comes after): never a call under way after this.
      this.ended.add(tool.end);
      if (!this.tools.delete(tool.end)) return;
    }
    this.arm();
  }

  /**
   * Output of the CLI's process that made no event (a log line, a chunk the adapter waits to complete), or any event: a
   * sign of life, which starts the silence again. Its timer is not set again for each piece (a chatty CLI writes many):
   * it looks at when the last one came once it fires (`check()`).
   */
  alive(): void {
    if (this.disposed || this.expired) return;
    this.lastEventAt = this.now();
  }

  /**
   * An approval or a hand-over waits for the user: the silence does not count until it is answered. Returns the one way
   * to end that wait, on this watchdog alone (never another attempt's) and once however often it is called.
   */
  waitStarted(): () => void {
    if (this.disposed || this.expired) return () => undefined;
    this.waiting++;
    this.arm();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      if (this.disposed || this.expired) return;
      this.waiting = Math.max(0, this.waiting - 1);
      this.lastEventAt = this.now();
      this.arm();
    };
  }

  /** Looks now: true when the CLI is taken for hung (the signal aborted). */
  check(): boolean {
    if (this.disposed || this.expired) return this.expired;
    const expired = heartbeatExpired({
      heartbeatMs: this.heartbeatMs,
      elapsedMs: Math.max(0, this.now() - this.lastEventAt),
      waitingUser: this.waiting > 0,
      activeTools: this.tools.size,
    });
    if (!expired) {
      this.arm();
      return false;
    }
    this.expired = true;
    this.clear();
    this.controller.abort();
    return true;
  }

  dispose(): void {
    this.disposed = true;
    this.clear();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Looks again when the silence would reach the limit; not while it cannot (a tool call, a wait, the watchdog off). */
  private arm(): void {
    this.clear();
    if (this.disposed || this.expired || this.heartbeatMs <= 0 || this.waiting > 0 || this.tools.size > 0) return;
    const left = Math.max(1, this.heartbeatMs - Math.max(0, this.now() - this.lastEventAt));
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.check();
      },
      Math.min(left, MAX_TIMER_MS),
    );
    this.timer.unref?.();
  }
}
