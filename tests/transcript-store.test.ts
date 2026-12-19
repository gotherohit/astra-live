import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TranscriptStore } from '../src/sessions/transcript-store';

const tempDirs: string[] = [];

function makeTempSessionsDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-live-sessions-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('TranscriptStore (~/.astra/live-sessions)', () => {
  it('creates, appends, lists, reads, and deletes live session transcripts', () => {
    const dir = makeTempSessionsDir();
    const store = new TranscriptStore(dir);

    const session = store.startSession('gemini');
    expect(store.getActiveSessionId()).toBe(session.id);

    store.appendEntry({ role: 'user', text: 'Open Notepad' });
    store.appendEntry({ role: 'tool', toolName: 'click', ok: true, text: 'Clicked Start menu' });
    store.endSession('done');
    expect(store.getActiveSessionId()).toBeNull();

    const list = store.listSessions();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(session.id);
    expect(list[0].provider).toBe('gemini');
    expect(list[0].preview).toBe('Open Notepad');

    const loaded = store.readSession(session.id);
    expect(loaded).not.toBeNull();
    expect(loaded!.entries).toHaveLength(4); // start + user + tool + end
    expect(loaded!.endedAt).not.toBeNull();

    expect(store.deleteSession(session.id)).toBe(true);
    expect(store.listSessions()).toHaveLength(0);
  });
});
