import { z } from "zod";

export const runtimeAuthKeeperTimingSchema = z.strictObject({
  contextMs: z.number().int().min(100).max(120_000),
  maxNativeMs: z.number().int().min(100).max(900_000),
  cleanupMs: z.number().int().min(100).max(10_000),
});

type Clock = () => { monotonic: number; wall: number };
type BoundSchedule = Readonly<{
  digest: string;
  deadlineAt: number;
  logicalStopAt: number;
  physicalStopAt: number;
}>;

export class RuntimeAuthKeeperDeadlineError extends Error {
  constructor() {
    super("Auth keeper deadline is unavailable");
    this.name = "RuntimeAuthKeeperDeadlineError";
  }
}

export class RuntimeAuthKeeperDeadline {
  readonly timing: z.infer<typeof runtimeAuthKeeperTimingSchema>;
  readonly contextStopAt: number;
  readonly absoluteStopAt: number;
  private monotonicFloor: number;
  private wallFloor: number;
  private invalid = false;
  private bound: BoundSchedule | null = null;

  constructor(
    timing: z.infer<typeof runtimeAuthKeeperTimingSchema>,
    private readonly clock: Clock = () => ({
      monotonic: performance.now(),
      wall: Date.now(),
    }),
  ) {
    this.timing = Object.freeze(runtimeAuthKeeperTimingSchema.parse(timing));
    const now = this.clock();
    if (
      !Number.isFinite(now.monotonic) ||
      now.monotonic < 0 ||
      !Number.isSafeInteger(now.wall) ||
      now.wall < 0
    )
      throw new RuntimeAuthKeeperDeadlineError();
    this.monotonicFloor = now.monotonic;
    this.wallFloor = now.wall;
    this.contextStopAt = now.monotonic + this.timing.contextMs;
    this.absoluteStopAt =
      this.contextStopAt + this.timing.maxNativeMs + this.timing.cleanupMs;
  }

  private readClock() {
    const now = this.clock();
    if (
      this.invalid ||
      !Number.isFinite(now.monotonic) ||
      now.monotonic < this.monotonicFloor ||
      !Number.isSafeInteger(now.wall) ||
      now.wall < this.wallFloor
    ) {
      this.invalid = true;
      throw new RuntimeAuthKeeperDeadlineError();
    }
    this.monotonicFloor = now.monotonic;
    this.wallFloor = now.wall;
    return now;
  }

  assertContextAllowed(): void {
    const now = this.readClock();
    if (this.bound !== null || now.monotonic >= this.contextStopAt)
      throw new RuntimeAuthKeeperDeadlineError();
  }

  bind(digest: string, deadlineAt: number): BoundSchedule {
    const now = this.readClock();
    if (
      !/^[a-f0-9]{64}$/.test(digest) ||
      !Number.isSafeInteger(deadlineAt) ||
      deadlineAt <= now.wall
    )
      throw new RuntimeAuthKeeperDeadlineError();
    if (this.bound !== null) {
      if (
        digest !== this.bound.digest ||
        deadlineAt !== this.bound.deadlineAt ||
        now.monotonic >= this.bound.logicalStopAt
      )
        throw new RuntimeAuthKeeperDeadlineError();
      return this.bound;
    }
    const remaining = deadlineAt - now.wall;
    const logicalStopAt = now.monotonic + remaining;
    const physicalStopAt = logicalStopAt + this.timing.cleanupMs;
    if (
      now.monotonic >= this.contextStopAt ||
      remaining > this.timing.maxNativeMs ||
      physicalStopAt > this.absoluteStopAt
    )
      throw new RuntimeAuthKeeperDeadlineError();
    this.bound = Object.freeze({
      digest,
      deadlineAt,
      logicalStopAt,
      physicalStopAt,
    });
    return this.bound;
  }

  assertStartAllowed(): void {
    const now = this.readClock();
    if (
      this.bound === null ||
      now.wall >= this.bound.deadlineAt ||
      now.monotonic >= this.bound.logicalStopAt
    )
      throw new RuntimeAuthKeeperDeadlineError();
  }

  schedule(): Readonly<{
    logicalStopAt: number;
    physicalStopAt: number;
    absoluteStopAt: number;
  }> {
    return Object.freeze({
      logicalStopAt: this.bound?.logicalStopAt ?? this.contextStopAt,
      physicalStopAt:
        this.bound?.physicalStopAt ??
        this.contextStopAt + this.timing.cleanupMs,
      absoluteStopAt: this.absoluteStopAt,
    });
  }
}
