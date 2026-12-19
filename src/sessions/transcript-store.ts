import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { getDefaultAstraDir } from '../config/astra-creds';
import type {
  LiveSessionSummary,
  LiveSessionTranscript,
  RealtimeProvider,
  TranscriptEntry
} from '../shared/types';

export function getLiveSessionsDir(astraDir = getDefaultAstraDir()): string {
  return path.join(astraDir, 'live-sessions');
}

function safeSessionId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Stores Astra Live session transcripts in ~/.astra/live-sessions/
 * so Live history stays inspectable without cluttering Astra coding chats.
 */
export class TranscriptStore {
  private readonly dir: string;
  private activeSession: LiveSessionTranscript | null = null;

  constructor(sessionsDir = getLiveSessionsDir()) {
    this.dir = sessionsDir;
  }

  getDir(): string {
    return this.dir;
  }

  getActiveSessionId(): string | null {
    return this.activeSession?.id ?? null;
  }

  startSession(provider: RealtimeProvider): LiveSessionTranscript {
    fs.mkdirSync(this.dir, { recursive: true });
    const now = Date.now();
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const shortId = crypto.randomBytes(3).toString('hex');
    const id = `${stamp}_${shortId}`;

    const session: LiveSessionTranscript = {
      id,
      provider,
      startedAt: now,
      endedAt: null,
      entries: [
        {
          timestamp: now,
          role: 'system',
          text: `Session started (${provider})`
        }
      ]
    };

    this.activeSession = session;
    this.persist(session);
    return session;
  }

  appendEntry(entry: Omit<TranscriptEntry, 'timestamp'> & { timestamp?: number }): void {
    if (!this.activeSession) return;
    this.activeSession.entries.push({
      timestamp: entry.timestamp ?? Date.now(),
      role: entry.role,
      text: entry.text,
      ...(entry.toolName ? { toolName: entry.toolName } : {}),
      ...(entry.ok !== undefined ? { ok: entry.ok } : {})
    });
    this.persist(this.activeSession);
  }

  endSession(reason?: string): void {
    if (!this.activeSession) return;
    const now = Date.now();
    this.activeSession.endedAt = now;
    if (reason) {
      this.activeSession.entries.push({
        timestamp: now,
        role: 'system',
        text: `Session ended (${reason})`
      });
    }
    this.persist(this.activeSession);
    this.activeSession = null;
  }

  listSessions(limit = 50): LiveSessionSummary[] {
    if (!fs.existsSync(this.dir)) return [];

    const files = fs
      .readdirSync(this.dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse()
      .slice(0, limit);

    const summaries: LiveSessionSummary[] = [];
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(this.dir, file), 'utf8');
        const parsed = JSON.parse(raw) as LiveSessionTranscript;
        const firstMeaningful =
          parsed.entries.find((e) => e.role !== 'system') ?? parsed.entries[0];
        summaries.push({
          id: parsed.id,
          provider: parsed.provider,
          startedAt: parsed.startedAt,
          endedAt: parsed.endedAt,
          entryCount: parsed.entries.length,
          preview: firstMeaningful?.text?.slice(0, 90) ?? 'Empty session'
        });
      } catch {
        // skip corrupted session file
      }
    }

    return summaries;
  }

  readSession(id: string): LiveSessionTranscript | null {
    const clean = safeSessionId(id);
    if (!clean) return null;
    const filePath = path.join(this.dir, `${clean}.json`);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as LiveSessionTranscript;
    } catch {
      return null;
    }
  }

  deleteSession(id: string): boolean {
    const clean = safeSessionId(id);
    if (!clean) return false;
    const filePath = path.join(this.dir, `${clean}.json`);
    if (!fs.existsSync(filePath)) return false;
    fs.unlinkSync(filePath);
    if (this.activeSession?.id === clean) {
      this.activeSession = null;
    }
    return true;
  }

  private persist(session: LiveSessionTranscript): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const filePath = path.join(this.dir, `${safeSessionId(session.id)}.json`);
    fs.writeFileSync(filePath, JSON.stringify(session, null, 2), 'utf8');
  }
}
