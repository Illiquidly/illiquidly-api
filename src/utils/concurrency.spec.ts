import { Coalescer, KeyedMutex, settleAll, Throttled } from "./concurrency";

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe("Coalescer", () => {
  it("shares one waiting run, which starts after everyone asked", async () => {
    const coalescer = new Coalescer<number>();
    let runs = 0;
    const run = () =>
      coalescer.run("key", async () => {
        const n = ++runs;
        await wait(10);
        if (n === 1) throw new Error("first run");
        return n;
      });
    const first = run();
    const others = [run(), run(), run()];
    await expect(first).rejects.toThrow("first run");
    expect(await Promise.all(others)).toEqual([2, 2, 2]);
    expect(await run()).toBe(3);
  });
});

describe("KeyedMutex", () => {
  it("runs the calls of a key one by one, in order, even if some fail", async () => {
    const mutex = new KeyedMutex();
    const log: string[] = [];
    const task = (name: string, fails = false) =>
      mutex.run("key", async () => {
        log.push(`+${name}`);
        await wait(5);
        log.push(`-${name}`);
        if (fails) throw new Error(name);
      });
    await Promise.allSettled([task("a", true), task("b"), task("c")]);
    expect(log).toEqual(["+a", "-a", "+b", "-b", "+c", "-c"]);
  });
});

describe("Throttled", () => {
  it("runs at most once per interval, and again after a failure", async () => {
    let runs = 0;
    const throttled = new Throttled(30, async () => {
      if (++runs === 1) throw new Error("first run");
    });
    await expect(throttled.run()).rejects.toThrow("first run");
    await Promise.all([throttled.run(), throttled.run()]);
    await throttled.run();
    expect(runs).toBe(2);
    await wait(40);
    await throttled.run();
    expect(runs).toBe(3);
  });
});

describe("settleAll", () => {
  it("waits for everything before it throws", async () => {
    let done = false;
    const slow = wait(20).then(() => (done = true));
    await expect(settleAll([Promise.reject(new Error("fast")), slow])).rejects.toThrow("fast");
    expect(done).toBe(true);
  });
});
