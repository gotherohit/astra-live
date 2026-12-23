import { fork, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import type {
  FocusInfo,
  KeyedControl,
  LocateResult,
  PhysicalDisplayBounds,
  SetValueResult,
  SnapshotOptions,
  UiControl
} from './uia-win32';

const SNAPSHOT_TIMEOUT_MS = 1200;
const LOCATE_TIMEOUT_MS = 700;
/** A call still running after this means the app being read has hung. */
const STUCK_MS = 5000;

export interface UiaBackend {
  snapshot(display: PhysicalDisplayBounds, options?: SnapshotOptions): Promise<KeyedControl[]>;
  locate(key: string): Promise<LocateResult | null>;
  setValue(key: string, value: number): Promise<SetValueResult | null>;
  focus(): Promise<FocusInfo | null>;
  dispose(): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  timer: NodeJS.Timeout;
}

/**
 * Runs UI Automation in its own process, with a time limit on every call. A busy
 * app can block a call for a long time. Only a process can be stopped in the
 * middle of one: ending a thread there takes the whole program down.
 */
export class UiaProcessBackend implements UiaBackend {
  private worker: ChildProcess | null = null;
  private seq = 0;
  private readonly pending = new Map<number, Pending>();
  private busySince = 0;
  private failures = 0;

  async snapshot(display: PhysicalDisplayBounds, options?: SnapshotOptions): Promise<KeyedControl[]> {
    const res = await this.request({ op: 'snapshot', display, options }, SNAPSHOT_TIMEOUT_MS);
    return (res as KeyedControl[] | null) ?? [];
  }

  async locate(key: string): Promise<LocateResult | null> {
    return (await this.request({ op: 'locate', key }, LOCATE_TIMEOUT_MS)) as LocateResult | null;
  }

  async setValue(key: string, value: number): Promise<SetValueResult | null> {
    return (await this.request({ op: 'setValue', key, value }, LOCATE_TIMEOUT_MS)) as SetValueResult | null;
  }

  async focus(): Promise<FocusInfo | null> {
    return (await this.request({ op: 'focus' }, LOCATE_TIMEOUT_MS)) as FocusInfo | null;
  }

  dispose(): void {
    const worker = this.worker;
    this.worker = null;
    this.settleAll();
    worker?.kill();
  }

  private request(message: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (process.platform !== 'win32' || this.failures >= 3) return Promise.resolve(null);
    if (this.busySince && Date.now() - this.busySince > STUCK_MS) {
      console.warn('[UIA] An app stopped answering; restarting the reader.');
      this.dispose();
    }
    const worker = this.ensureWorker();
    return new Promise((resolve) => {
      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(null);
      }, timeoutMs);
      this.pending.set(id, { resolve, timer });
      if (!this.busySince) this.busySince = Date.now();
      worker.send({ id, ...message }, () => {}); // a closed channel is handled by 'exit'
    });
  }

  private ensureWorker(): ChildProcess {
    if (this.worker) return this.worker;
    const worker = fork(path.join(__dirname, 'uia-worker.js'), [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      execArgv: [],
      windowsHide: true
    } as Parameters<typeof fork>[2]);
    worker.unref();
    worker.channel?.unref();
    this.busySince = 0;
    worker.on('message', (raw) => {
      const msg = raw as { id: number; result?: unknown; error?: string };
      if (this.worker !== worker) return;
      this.busySince = 0;
      this.failures = 0;
      if (msg.error) console.warn('[UIA]', msg.error);
      const entry = this.pending.get(msg.id);
      if (!entry) return; // timed out earlier
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      entry.resolve(msg.result ?? null);
    });
    const stopped = (why: unknown) => {
      if (this.worker !== worker) return;
      console.warn('[UIA] Reader stopped:', why instanceof Error ? why.message : why);
      this.failures++;
      this.worker = null;
      this.settleAll();
    };
    worker.on('error', stopped);
    worker.on('exit', stopped);
    this.worker = worker;
    return worker;
  }

  private settleAll(): void {
    this.busySince = 0;
    for (const { resolve, timer } of this.pending.values()) {
      clearTimeout(timer);
      resolve(null);
    }
    this.pending.clear();
  }
}

/**
 * The controls the model may click. A number stays with one real control until
 * `startTask`, so a number from an older list can never mean something else.
 */
export class UiMap {
  private readonly ids = new Map<string, number>();
  private readonly known = new Map<number, KeyedControl>();
  private latest: UiControl[] = [];
  private nextId = 1;

  constructor(private readonly backend: UiaBackend = new UiaProcessBackend()) {}

  startTask(): void {
    this.ids.clear();
    this.known.clear();
    this.latest = [];
    this.nextId = 1;
  }

  async refresh(display: PhysicalDisplayBounds, hwnd?: number): Promise<UiControl[]> {
    const controls = await this.backend.snapshot(display, hwnd ? { hwnd } : undefined);
    this.latest = controls.map((control) => {
      let id = this.ids.get(control.key);
      if (id === undefined) {
        id = this.nextId++;
        this.ids.set(control.key, id);
      }
      const entry = { ...control, id };
      this.known.set(id, entry);
      return entry;
    });
    return this.latest;
  }

  /** The most recent list. */
  current(): UiControl[] {
    return this.latest;
  }

  get(id: number): UiControl | null {
    return this.known.get(id) ?? null;
  }

  /** null when Windows did not answer in time. */
  async locate(id: number): Promise<LocateResult | null> {
    const control = this.known.get(id);
    return control ? this.backend.locate(control.key) : { status: 'gone' };
  }

  async setValue(id: number, value: number): Promise<SetValueResult | null> {
    const control = this.known.get(id);
    return control ? this.backend.setValue(control.key, value) : { status: 'gone' };
  }

  /** What has the keyboard; null when Windows did not answer in time. */
  async focus(): Promise<FocusInfo | null> {
    return this.backend.focus();
  }

  dispose(): void {
    this.backend.dispose();
  }
}
