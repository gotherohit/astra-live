import { isBoardEmpty, renderOnBoard } from './board';
import type { AstraOverlayAPI } from '../../preload/overlay';
import type {
  AiCursorCommand,
  ApprovalRequest,
  ClarificationPrompt,
  ClickRippleCommand,
  HighlightBoxCommand,
  ListeningHint,
  OverlayCaption,
  ScreenAnnotationCommand,
  WhiteboardDrawCommand
} from '../../shared/types';

declare global {
  interface Window {
    astraOverlay: AstraOverlayAPI;
  }
}

const highlightsLayer = document.getElementById('highlights-layer') as HTMLElement;
const annotationsLayer = document.getElementById('annotations-layer') as HTMLElement;
const ripplesLayer = document.getElementById('ripples-layer') as HTMLElement;
const aiCursorEl = document.getElementById('ai-cursor') as HTMLElement;
const aiCursorLabel = document.getElementById('ai-cursor-label') as HTMLElement;
const captionContainer = document.getElementById('caption-container') as HTMLElement;
const cardContainer = document.getElementById('card-container') as HTMLElement;

let captionTimer: number | null = null;

function checkEmptyAndHide(): void {
  const cursorVisible = !aiCursorEl.classList.contains('hidden');
  const hasAny =
    cursorVisible ||
    !isBoardEmpty() ||
    !questionEl.classList.contains('hidden') ||
    !ignoredEl.classList.contains('hidden') ||
    highlightsLayer.childElementCount > 0 ||
    annotationsLayer.childElementCount > 0 ||
    ripplesLayer.childElementCount > 0 ||
    captionContainer.childElementCount > 0 ||
    cardContainer.childElementCount > 0;
  if (!hasAny) {
    window.astraOverlay.notifyEmpty();
  }
}

function toPercent(norm: number): string {
  const clamped = Math.max(0, Math.min(1000, norm));
  return `${clamped / 10}%`;
}

function renderHighlightBox(cmd: HighlightBoxCommand): void {
  const existing = highlightsLayer.querySelector(`[data-id="${cmd.id}"]`);
  if (existing) existing.remove();

  const el = document.createElement('div');
  el.className = 'highlight-box';
  el.dataset.id = cmd.id;
  el.style.left = toPercent(cmd.rect.x);
  el.style.top = toPercent(cmd.rect.y);
  el.style.width = toPercent(cmd.rect.width);
  el.style.height = toPercent(cmd.rect.height);
  if (cmd.color) {
    el.style.setProperty('--hl-color', cmd.color);
  }

  if (cmd.label) {
    const label = document.createElement('div');
    label.className = 'highlight-label';
    label.textContent = cmd.label;
    el.appendChild(label);
  }

  highlightsLayer.appendChild(el);

  const ttl = cmd.ttlMs ?? 2400;
  if (ttl > 0) {
    window.setTimeout(() => {
      el.classList.add('fade-out');
      window.setTimeout(() => {
        el.remove();
        checkEmptyAndHide();
      }, 260);
    }, ttl);
  }
}

function renderClickRipple(cmd: ClickRippleCommand): void {
  const left = toPercent(cmd.point.x);
  const top = toPercent(cmd.point.y);
  const color = cmd.color ?? '#38e8ff';

  const ring = document.createElement('div');
  ring.className = 'click-ripple';
  ring.style.left = left;
  ring.style.top = top;
  ring.style.setProperty('--ripple-color', color);

  const dot = document.createElement('div');
  dot.className = 'click-ripple-dot';
  dot.style.left = left;
  dot.style.top = top;
  dot.style.setProperty('--ripple-color', color);

  ripplesLayer.appendChild(ring);
  ripplesLayer.appendChild(dot);

  let labelEl: HTMLDivElement | null = null;
  if (cmd.label) {
    labelEl = document.createElement('div');
    labelEl.className = 'click-ripple-label';
    labelEl.style.left = left;
    labelEl.style.top = top;
    labelEl.textContent = cmd.label;
    ripplesLayer.appendChild(labelEl);
  }

  const ttl = cmd.ttlMs ?? 1200;
  window.setTimeout(() => {
    ring.remove();
    dot.remove();
    labelEl?.remove();
    checkEmptyAndHide();
  }, ttl);
}

function renderCaption(caption: OverlayCaption): void {
  if (captionTimer !== null) {
    window.clearTimeout(captionTimer);
    captionTimer = null;
  }

  let pill = captionContainer.querySelector('.caption-pill') as HTMLDivElement | null;
  if (!pill) {
    pill = document.createElement('div');
    captionContainer.appendChild(pill);
  }
  pill.className = `caption-pill tone-${caption.tone ?? 'info'}`;
  pill.style.opacity = '1';
  pill.textContent = caption.text;

  const ttl = caption.ttlMs ?? 2400;
  if (ttl > 0) {
    captionTimer = window.setTimeout(() => {
      if (!pill) return;
      pill.style.opacity = '0';
      window.setTimeout(() => {
        if (pill && pill.parentElement === captionContainer && pill.style.opacity === '0') {
          pill.remove();
        }
        checkEmptyAndHide();
      }, 240);
    }, ttl);
  }
}

let listeningHint: ListeningHint = { listening: null, shortcut: null };

/** Tells on the card whether it can be answered by voice, and changes when the shortcut is pressed. */
function renderListening(hint: ListeningHint = listeningHint): void {
  listeningHint = hint;
  const line = cardContainer.querySelector<HTMLElement>('.card-listening');
  if (!line) return;
  const keys = hint.shortcut ? ` Press ${hint.shortcut} to answer by voice.` : '';
  line.classList.toggle('off', !hint.listening);
  line.textContent = hint.listening ? line.dataset.say! : `Listening is off.${keys}`;
}

function listeningLine(say: string): HTMLElement {
  const line = document.createElement('div');
  line.className = 'card-listening';
  line.dataset.say = say;
  return line;
}

function renderApprovalCard(req: ApprovalRequest): void {
  cardContainer.innerHTML = '';
  if (req.targetRect) {
    renderHighlightBox({
      id: `approval-${req.id}`,
      rect: req.targetRect,
      label: req.title,
      color: '#fbbf24',
      ttlMs: 0
    });
  }

  const card = document.createElement('div');
  card.className = 'overlay-card';

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = req.title;

  const desc = document.createElement('div');
  desc.className = 'card-desc';
  desc.textContent = req.description;

  const summary = document.createElement('div');
  summary.className = 'card-summary';
  summary.textContent = req.actionSummary;

  const actions = document.createElement('div');
  actions.className = 'card-actions';

  const reply = (approved: boolean, forTask = false) => {
    cardContainer.innerHTML = '';
    highlightsLayer.querySelector(`[data-id="approval-${req.id}"]`)?.remove();
    window.astraOverlay.replyApproval({ id: req.id, approved, forTask });
    checkEmptyAndHide();
  };
  const denyBtn = document.createElement('button');
  denyBtn.className = 'card-btn danger';
  denyBtn.textContent = 'Deny';
  denyBtn.addEventListener('click', () => reply(false));

  const approveBtn = document.createElement('button');
  approveBtn.className = 'card-btn primary';
  approveBtn.textContent = 'Approve';
  approveBtn.addEventListener('click', () => reply(true));

  actions.append(denyBtn);
  if (req.canAllowForTask) {
    const taskBtn = document.createElement('button');
    taskBtn.className = 'card-btn';
    taskBtn.textContent = 'Allow for this task';
    taskBtn.title = 'Do not ask again for actions of this kind until the task ends';
    taskBtn.addEventListener('click', () => reply(true, true));
    actions.append(taskBtn);
  }
  actions.append(approveBtn);
  card.append(title, desc, summary, listeningLine('Listening: say “yes” or “no”.'), actions);
  cardContainer.appendChild(card);
  renderListening();
}

function renderClarificationCard(prompt: ClarificationPrompt): void {
  cardContainer.innerHTML = '';

  const card = document.createElement('div');
  card.className = 'overlay-card';

  const title = document.createElement('div');
  title.className = 'card-title';
  title.textContent = prompt.title;

  const msg = document.createElement('div');
  msg.className = 'card-desc';
  msg.textContent = prompt.message;

  const input = document.createElement('input');
  input.className = 'card-input';
  input.type = 'text';
  input.placeholder = prompt.placeholder ?? 'Type or speak your answer…';

  const actions = document.createElement('div');
  actions.className = 'card-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.className = 'card-btn';
  cancelBtn.textContent = 'Cancel';
  cancelBtn.addEventListener('click', () => {
    cardContainer.innerHTML = '';
    window.astraOverlay.replyClarification({ id: prompt.id, text: null });
    checkEmptyAndHide();
  });

  const submitBtn = document.createElement('button');
  submitBtn.className = 'card-btn primary';
  submitBtn.textContent = 'Send';
  const submit = () => {
    const val = input.value.trim();
    cardContainer.innerHTML = '';
    window.astraOverlay.replyClarification({ id: prompt.id, text: val || null });
    checkEmptyAndHide();
  };
  submitBtn.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
    if (e.key === 'Escape') cancelBtn.click();
  });

  actions.append(cancelBtn, submitBtn);
  card.append(title, msg, input, listeningLine('Listening: say your answer.'), actions);
  cardContainer.appendChild(card);
  renderListening();
  window.setTimeout(() => input.focus(), 40);
}

function renderAiCursor(cmd: AiCursorCommand): void {
  if (!cmd.visible || !cmd.point) {
    aiCursorEl.classList.add('hidden');
    checkEmptyAndHide();
    return;
  }
  aiCursorEl.style.left = toPercent(cmd.point.x);
  aiCursorEl.style.top = toPercent(cmd.point.y);
  aiCursorLabel.textContent = cmd.label || 'Astra Live';
  aiCursorEl.classList.remove('hidden');
}

function renderAnnotation(cmd: ScreenAnnotationCommand): void {
  const left = toPercent(cmd.point.x);
  const top = toPercent(cmd.point.y);
  const color = cmd.color ?? '#67e8f9';

  const group = document.createElement('div');
  group.dataset.id = cmd.id;

  if (cmd.kind === 'circle') {
    const r = cmd.radiusPx ?? 34;
    const circle = document.createElement('div');
    circle.className = 'annotation-circle';
    circle.style.left = left;
    circle.style.top = top;
    circle.style.width = `${r * 2}px`;
    circle.style.height = `${r * 2}px`;
    circle.style.setProperty('--ann-color', color);
    group.appendChild(circle);
  }

  if (cmd.text) {
    const callout = document.createElement('div');
    callout.className = 'annotation-callout';
    callout.style.left = left;
    callout.style.top = top;
    callout.style.setProperty('--ann-color', color);
    callout.textContent = cmd.text;
    group.appendChild(callout);
  }

  annotationsLayer.appendChild(group);
  const ttl = cmd.ttlMs ?? 2800;
  if (ttl > 0) {
    window.setTimeout(() => {
      group.remove();
      checkEmptyAndHide();
    }, ttl);
  }
}

const toolbar = document.getElementById('board-toolbar') as HTMLElement;
const toolbarText = document.getElementById('board-toolbar-text') as HTMLElement;
const keepButton = document.getElementById('board-keep') as HTMLButtonElement;
const closeButton = document.getElementById('board-close') as HTMLButtonElement;
const questionEl = document.getElementById('question') as HTMLElement;
const ignoredEl = document.getElementById('ignored') as HTMLElement;
const ignoredText = document.getElementById('ignored-text') as HTMLElement;
const questionText = document.getElementById('question-text') as HTMLElement;

function askToClose(ask: boolean): void {
  toolbar.classList.toggle('asking', ask);
  keepButton.classList.toggle('hidden', !ask);
  toolbarText.textContent = ask ? 'Done with this? Say “yes”, or “keep it”' : 'Say “close it” or press Esc';
}

function renderWhiteboard(cmd: WhiteboardDrawCommand): void {
  renderOnBoard(cmd);
  askToClose(false);
  toolbar.classList.toggle('hidden', isBoardEmpty());
  checkEmptyAndHide();
}

function renderQuestion(text: string | null): void {
  questionText.textContent = text ?? '';
  questionEl.classList.toggle('hidden', text === null);
  // The caption below would repeat it.
  if (text !== null) captionContainer.innerHTML = '';
  checkEmptyAndHide();
}

function renderIgnored(words: string | null): void {
  const short = words && words.length > 70 ? `${words.slice(0, 70)}…` : words;
  ignoredText.textContent = short ? `Ignored: “${short}” Say it again, or` : '';
  ignoredEl.classList.toggle('hidden', words === null);
  checkEmptyAndHide();
}

function closeCard(): void {
  cardContainer.innerHTML = '';
  highlightsLayer.querySelectorAll('[data-id^="approval-"]').forEach((el) => el.remove());
  checkEmptyAndHide();
}

keepButton.addEventListener('click', () => askToClose(false));
closeButton.addEventListener('click', () => {
  renderWhiteboard({ id: 'clear', action: 'clear' });
  window.astraOverlay.drawingClosed();
});
document.getElementById('ignored-use')?.addEventListener('click', () => {
  renderIgnored(null);
  window.astraOverlay.useIgnored();
});
document.getElementById('question-close')?.addEventListener('click', () => {
  renderQuestion(null);
  window.astraOverlay.questionClosed();
});

// Only these small bars take clicks; everything else reaches the app below. The page gets
// no pointer events while clicks pass through, so the main process compares the positions.
const reportBars = () => {
  const bars = [toolbar, questionEl, ignoredEl].filter((bar) => !bar.classList.contains('hidden'));
  window.astraOverlay.setBars(
    bars.map((bar) => {
      const { x, y, width, height } = bar.getBoundingClientRect();
      return { x, y, width, height };
    })
  );
};
const barsChanged = new ResizeObserver(reportBars);
barsChanged.observe(toolbar);
barsChanged.observe(questionEl);
barsChanged.observe(ignoredEl);
window.addEventListener('resize', reportBars);

window.astraOverlay.onHighlightBox(renderHighlightBox);
window.astraOverlay.onClickRipple(renderClickRipple);
window.astraOverlay.onAiCursor(renderAiCursor);
window.astraOverlay.onAnnotation(renderAnnotation);
window.astraOverlay.onWhiteboard(renderWhiteboard);
window.astraOverlay.onCaption(renderCaption);
window.astraOverlay.onShowApproval(renderApprovalCard);
window.astraOverlay.onShowClarification(renderClarificationCard);
window.astraOverlay.onCloseCard(closeCard);
window.astraOverlay.onQuestion(renderQuestion);
window.astraOverlay.onAskClose(askToClose);
window.astraOverlay.onListening(renderListening);
window.astraOverlay.onIgnored(renderIgnored);
