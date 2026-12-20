const fps = 30;
type Tick = () => void;

export class MotionClock {
  private readonly pending = new Map<Tick, number>();
  private timer?: ReturnType<typeof setTimeout>;
  private due = Infinity;
  private firing = false;
  private paused = false;
  private hidden = false;
  onViewport?: (visible: ReadonlySet<object> | undefined) => void;

  get ticking() { return this.firing; }

  request(tick: Tick, speed: "fast" | "slow" | number = "fast") {
    const now = performance.now();
    const rate = speed === "slow" ? 10 : fps;
    const slot = typeof speed === "number" ? Math.ceil((now + speed) * rate / 1000) : Math.floor(now * rate / 1000) + 1;
    const due = slot * 1000 / rate;
    if ((this.pending.get(tick) ?? Infinity) <= due) return;
    this.pending.set(tick, due);
    if (due < this.due) this.schedule();
  }

  cancel(tick: Tick) {
    if (this.pending.delete(tick)) this.schedule();
  }

  setHidden(hidden: boolean) {
    this.hidden = hidden;
    this.schedule();
  }

  pause(paused: boolean) {
    this.paused = paused;
    this.schedule();
  }

  private schedule() {
    if (this.firing) return;
    const due = this.paused || this.hidden ? Infinity : Math.min(...this.pending.values());
    if (due === this.due) return;
    clearTimeout(this.timer);
    this.due = due;
    if (due === Infinity) {
      this.timer = undefined;
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.due = Infinity;
      this.firing = true;
      const now = performance.now();
      try {
        for (const [tick, at] of [...this.pending]) {
          if (at > now || this.pending.get(tick) !== at) continue;
          this.pending.delete(tick);
          tick();
        }
      } finally {
        this.firing = false;
        this.schedule();
      }
    }, Math.ceil(due - performance.now()));
    this.timer.unref();
  }
}

export function motionFor(tui: object) {
  const host = tui as { motionClock?: MotionClock };
  return host.motionClock ??= new MotionClock();
}
