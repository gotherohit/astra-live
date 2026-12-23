import { UiaSession, type PhysicalDisplayBounds, type SnapshotOptions } from './uia-win32';

export type UiaRequest =
  | { id: number; op: 'snapshot'; display: PhysicalDisplayBounds; options?: SnapshotOptions }
  | { id: number; op: 'focus' }
  | { id: number; op: 'locate'; key: string }
  | { id: number; op: 'setValue'; key: string; value: number };

const session = new UiaSession();

process.on('disconnect', () => process.exit(0));
process.on('message', (req: UiaRequest) => {
  try {
    const result =
      req.op === 'snapshot'
        ? session.snapshot(req.display, req.options)
        : req.op === 'focus'
          ? session.focus()
        : req.op === 'setValue'
          ? session.setValue(req.key, req.value)
          : session.locate(req.key);
    process.send?.({ id: req.id, result });
  } catch (err) {
    process.send?.({ id: req.id, error: err instanceof Error ? err.message : String(err) });
  }
});
