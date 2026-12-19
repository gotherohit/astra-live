import type { AstraHistoryAPI } from '../../preload/history';
import type { LiveSessionSummary, LiveSessionTranscript } from '../../shared/types';

declare global {
  interface Window {
    astraHistory: AstraHistoryAPI;
  }
}

const sessionList = document.getElementById('session-list') as HTMLElement;
const detailTitle = document.getElementById('detail-title') as HTMLElement;
const detailMeta = document.getElementById('detail-meta') as HTMLElement;
const transcriptView = document.getElementById('transcript-view') as HTMLElement;
const btnRefresh = document.getElementById('btn-refresh') as HTMLButtonElement;
const btnDelete = document.getElementById('btn-delete') as HTMLButtonElement;

let selectedId: string | null = null;
let sessions: LiveSessionSummary[] = [];

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

function formatDate(ts: number): string {
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function renderList(): void {
  sessionList.innerHTML = '';
  if (sessions.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No Live sessions yet.';
    sessionList.appendChild(empty);
    return;
  }

  for (const s of sessions) {
    const btn = document.createElement('button');
    btn.className = `session-item${s.id === selectedId ? ' active' : ''}`;
    btn.type = 'button';

    const top = document.createElement('div');
    top.className = 'session-top';
    top.innerHTML = `<span>${s.provider}</span><span>${formatDate(s.startedAt)}</span>`;

    const preview = document.createElement('div');
    preview.className = 'session-preview';
    preview.textContent = s.preview;

    btn.append(top, preview);
    btn.addEventListener('click', () => {
      void selectSession(s.id);
    });
    sessionList.appendChild(btn);
  }
}

function renderDetail(session: LiveSessionTranscript | null): void {
  transcriptView.innerHTML = '';
  if (!session) {
    detailTitle.textContent = 'Select a session';
    detailMeta.textContent = 'Live transcripts are stored separately from Astra coding chats.';
    btnDelete.classList.add('hidden');
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No session selected.';
    transcriptView.appendChild(empty);
    return;
  }

  detailTitle.textContent = `Session · ${session.provider}`;
  detailMeta.textContent = `${formatDate(session.startedAt)} · ${session.entries.length} events`;
  btnDelete.classList.remove('hidden');

  for (const entry of session.entries) {
    const row = document.createElement('div');
    row.className = `entry role-${entry.role}`;

    const meta = document.createElement('div');
    meta.className = 'entry-meta';
    const roleLabel = entry.toolName ? `tool · ${entry.toolName}` : entry.role;
    meta.innerHTML = `<span>${roleLabel}</span><span>${formatTime(entry.timestamp)}</span>`;

    const text = document.createElement('div');
    text.className = 'entry-text';
    text.textContent = entry.text;

    row.append(meta, text);
    transcriptView.appendChild(row);
  }
}

async function selectSession(id: string): Promise<void> {
  selectedId = id;
  renderList();
  const data = await window.astraHistory.readSession(id);
  renderDetail(data);
}

async function refresh(): Promise<void> {
  sessions = await window.astraHistory.listSessions();
  if (selectedId && !sessions.some((s) => s.id === selectedId)) {
    selectedId = null;
  }
  if (!selectedId && sessions.length > 0) {
    selectedId = sessions[0].id;
  }
  renderList();
  if (selectedId) {
    const data = await window.astraHistory.readSession(selectedId);
    renderDetail(data);
  } else {
    renderDetail(null);
  }
}

btnRefresh.addEventListener('click', () => {
  void refresh();
});

btnDelete.addEventListener('click', async () => {
  if (!selectedId) return;
  await window.astraHistory.deleteSession(selectedId);
  selectedId = null;
  await refresh();
});

void refresh();
