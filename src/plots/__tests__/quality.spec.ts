import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import {
  QUALITY_LEVELS,
  QualityMonitor,
  openingQuality,
  rememberQuality,
  type QualityMonitorOptions,
  type QualityTier,
} from "../quality";

/** A monitor with the awkward defaults turned off, so a test can be short. */
function monitor(options: QualityMonitorOptions = {}): QualityMonitor {
  return new QualityMonitor({
    warmupFrames: 0,
    warmupMs: 0,
    window: 4,
    ...options,
  });
}

/**
 * Feeds `count` frames of `frameMs` each and returns every verdict.
 *
 * The clock is carried between calls, because frame times are intervals: a
 * test that restarted it would be handing the monitor a gap.
 */
function run(
  subject: QualityMonitor,
  frameMs: number,
  count: number,
  clock: { now: number },
): (QualityTier | null)[] {
  const verdicts: (QualityTier | null)[] = [];
  for (let i = 0; i < count; i++) {
    clock.now += frameMs;
    verdicts.push(subject.sample(clock.now));
  }
  return verdicts;
}

function clock(): { now: number } {
  return { now: 0 };
}

describe("QUALITY_LEVELS", () => {
  it("asks for strictly less on the low tier", () => {
    const { high, low } = QUALITY_LEVELS;
    expect(low.pixelRatioCap).toBeLessThan(high.pixelRatioCap);
    expect(low.samples).toBeLessThan(high.samples);
    expect(low.shadowMapSize).toBeLessThan(high.shadowMapSize);
    expect(low.bloom).toBe(false);
    expect(low.depthOfField).toBe(false);
    expect(low.pickEveryFrame).toBe(false);
  });
});

describe("QualityMonitor sampling", () => {
  it("starts on the tier it was given", () => {
    expect(monitor().tier).toBe("high");
    expect(monitor({ tier: "low" }).tier).toBe("low");
    expect(monitor({ tier: "low" }).level).toBe(QUALITY_LEVELS.low);
  });

  it("gives no verdict before a full window has been measured", () => {
    const subject = monitor();
    // Five calls: the first only sets the baseline, so four are measured.
    const verdicts = run(subject, 30, 4, clock());
    expect(verdicts).toEqual([null, null, null, null]);
  });

  it("demotes once a window of frames misses the budget", () => {
    const subject = monitor();
    const verdicts = run(subject, 30, 5, clock());
    expect(verdicts.at(-1)).toBe("low");
    expect(subject.tier).toBe("low");
  });

  it("stays on the rich picture while frames fit", () => {
    const subject = monitor();
    expect(run(subject, 16, 20, clock())).not.toContain("low");
    expect(subject.tier).toBe("high");
  });

  it("judges on the median, so a lone stutter is not a verdict", () => {
    const subject = monitor();
    const time = clock();
    run(subject, 16, 4, time);
    // One frame four times over budget, inside an otherwise comfortable window.
    time.now += 300;
    expect(subject.sample(time.now)).toBe(null);
    expect(subject.tier).toBe("high");
  });

  it("does not measure the interval across a skipped frame", () => {
    const subject = monitor({ window: 1 });
    const time = clock();
    expect(subject.sample(time.now)).toBe(null);

    subject.skip();
    // Five seconds of a board that had nothing to redraw.
    time.now += 5000;
    expect(subject.sample(time.now)).toBe(null);
    expect(subject.tier).toBe("high");
  });

  it("discards a stall rather than reading it as a frame", () => {
    const subject = monitor({ window: 1 });
    const time = clock();
    subject.sample(time.now);
    time.now += 600;
    expect(subject.sample(time.now)).toBe(null);
    expect(subject.tier).toBe("high");
  });

  it("ignores the warm-up, where every machine looks slow", () => {
    const subject = monitor({ warmupFrames: 10, window: 1 });
    const time = clock();
    // Nine frames of shader compilation and first decodes.
    expect(run(subject, 80, 9, time)).not.toContain("low");
    // Past the warm-up the same frame time is now evidence.
    expect(run(subject, 80, 2, time).at(-1)).toBe("low");
  });

  it("ignores the warm-up by time as well as by frame count", () => {
    const subject = monitor({ warmupFrames: 0, warmupMs: 1000, window: 1 });
    const time = clock();
    expect(run(subject, 30, 4, time)).not.toContain("low");
    time.now = 1000;
    subject.skip();
    expect(run(subject, 30, 2, time).at(-1)).toBe("low");
  });
});

describe("QualityMonitor promotion", () => {
  it("promotes a board hitting vsync on a 60Hz panel", () => {
    // The trap this threshold exists for: a comfortable 60Hz board measures
    // 16.7ms and never any less, so a budget under that is never met.
    const subject = monitor({
      tier: "low",
      promoteWindows: 1,
      cooldownMs: 0,
      window: 4,
    });
    expect(run(subject, 16.7, 5, clock()).at(-1)).toBe("high");
  });

  it("waits for consecutive good windows", () => {
    const subject = monitor({
      tier: "low",
      promoteWindows: 2,
      cooldownMs: 0,
      window: 4,
    });
    const time = clock();
    expect(run(subject, 16, 5, time).at(-1)).toBe(null);
    expect(run(subject, 16, 4, time).at(-1)).toBe("high");
  });

  it("forgets its good windows when one goes bad", () => {
    const subject = monitor({
      tier: "low",
      promoteWindows: 2,
      cooldownMs: 0,
      window: 2,
    });
    const time = clock();
    run(subject, 16, 3, time);
    // A window over the promotion budget but under the demotion one.
    run(subject, 20, 2, time);
    expect(run(subject, 16, 2, time).at(-1)).toBe(null);
  });

  it("does not promote until the cooldown since the last change has passed", () => {
    const subject = monitor({
      promoteWindows: 1,
      cooldownMs: 10_000,
      window: 2,
    });
    const time = clock();
    expect(run(subject, 30, 3, time).at(-1)).toBe("low");

    // Fast frames straight away are not enough.
    expect(run(subject, 16, 4, time)).not.toContain("high");

    subject.skip();
    time.now += 10_000;
    expect(run(subject, 16, 3, time).at(-1)).toBe("high");
  });

  it("waits longer each time a promotion has to be taken back", () => {
    const subject = monitor({ promoteWindows: 1, cooldownMs: 1000, window: 2 });
    const time = clock();
    run(subject, 30, 3, time);

    subject.skip();
    time.now += 1000;
    expect(run(subject, 16, 3, time).at(-1)).toBe("high");

    // Taken back: this demotion is the flap the cooldown escalates for.
    subject.skip();
    time.now += 1000;
    expect(run(subject, 30, 3, time).at(-1)).toBe("low");

    // One base cooldown is no longer enough.
    subject.skip();
    time.now += 1000;
    expect(run(subject, 16, 3, time)).not.toContain("high");

    subject.skip();
    time.now += 2000;
    expect(run(subject, 16, 3, time).at(-1)).toBe("high");
  });
});

describe("openingQuality", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("opens on the rich picture by default, and keeps watching", () => {
    expect(openingQuality("")).toEqual({ tier: "high", automatic: true });
  });

  it("honours a tier named in the URL and stops watching", () => {
    expect(openingQuality("?quality=low")).toEqual({
      tier: "low",
      automatic: false,
    });
    expect(openingQuality("?quality=high")).toEqual({
      tier: "high",
      automatic: false,
    });
  });

  it("treats auto as the default with watching left on", () => {
    expect(openingQuality("?quality=auto")).toEqual({
      tier: "high",
      automatic: true,
    });
  });

  it("opens on the tier it settled on last visit", () => {
    rememberQuality("low");
    expect(openingQuality("")).toEqual({ tier: "low", automatic: true });
  });

  it("lets the URL override what it remembered", () => {
    rememberQuality("low");
    expect(openingQuality("?quality=high")).toEqual({
      tier: "high",
      automatic: false,
    });
  });

  it("ignores a value that is not a tier", () => {
    expect(openingQuality("?quality=ultra")).toEqual({
      tier: "high",
      automatic: true,
    });
  });

  it("survives storage that refuses to be read", () => {
    vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw new Error("access denied");
    });
    expect(openingQuality("")).toEqual({ tier: "high", automatic: true });
  });

  it("survives storage that refuses to be written", () => {
    vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    expect(() => rememberQuality("low")).not.toThrow();
  });
});
