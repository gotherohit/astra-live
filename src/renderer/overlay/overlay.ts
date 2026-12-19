import type { AstraOverlayAPI } from '../../preload/overlay';
import type {
  AiCursorCommand,
  ApprovalRequest,
  ClarificationPrompt,
  ClickRippleCommand,
  HighlightBoxCommand,
  OverlayCaption,
  ScreenAnnotationCommand,
  WhiteboardDrawCommand
} from '../../shared/types';

declare global {
  interface Window {
    astraOverlay: AstraOverlayAPI;
  }
}

const whiteboardSvg = document.getElementById('whiteboard-svg') as unknown as SVGSVGElement;
const whiteboardLayer = document.getElementById('whiteboard-layer') as HTMLElement;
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
    whiteboardSvg.childElementCount > 0 ||
    whiteboardLayer.childElementCount > 0 ||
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

  const denyBtn = document.createElement('button');
  denyBtn.className = 'card-btn danger';
  denyBtn.textContent = 'Deny';
  denyBtn.addEventListener('click', () => {
    cardContainer.innerHTML = '';
    highlightsLayer.querySelector(`[data-id="approval-${req.id}"]`)?.remove();
    window.astraOverlay.replyApproval({ id: req.id, approved: false });
    checkEmptyAndHide();
  });

  const approveBtn = document.createElement('button');
  approveBtn.className = 'card-btn primary';
  approveBtn.textContent = 'Approve';
  approveBtn.addEventListener('click', () => {
    cardContainer.innerHTML = '';
    highlightsLayer.querySelector(`[data-id="approval-${req.id}"]`)?.remove();
    window.astraOverlay.replyApproval({ id: req.id, approved: true });
    checkEmptyAndHide();
  });

  actions.append(denyBtn, approveBtn);
  card.append(title, desc, summary, actions);
  cardContainer.appendChild(card);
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
  card.append(title, msg, input, actions);
  cardContainer.appendChild(card);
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
  aiCursorLabel.textContent = cmd.label || 'Astra';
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

const SVG_NS = 'http://www.w3.org/2000/svg';

function renderWhiteboard(cmd: WhiteboardDrawCommand): void {
  if (cmd.action === 'clear') {
    whiteboardSvg.innerHTML = '';
    whiteboardLayer.innerHTML = '';
    checkEmptyAndHide();
    return;
  }

  const color = cmd.color ?? '#38BDF8';
  const createdEls: Element[] = [];

  if (cmd.action === 'arrow') {
    const x1 = Math.max(0, Math.min(1000, cmd.x ?? 300));
    const y1 = Math.max(0, Math.min(1000, cmd.y ?? 300));
    const x2 = Math.max(0, Math.min(1000, cmd.toX ?? 500));
    const y2 = Math.max(0, Math.min(1000, cmd.toY ?? 500));

    // Smooth curved quadratic Bezier arrow
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2 - 40;
    const pathEl = document.createElementNS(SVG_NS, 'path');
    pathEl.setAttribute('d', `M ${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`);
    pathEl.setAttribute('class', 'wb-arrow-path');
    pathEl.setAttribute('stroke', color);
    whiteboardSvg.appendChild(pathEl);
    createdEls.push(pathEl);

    // Arrowhead triangle at (x2, y2)
    const angle = Math.atan2(y2 - my, x2 - mx);
    const headLen = 18;
    const ax1 = x2 - headLen * Math.cos(angle - Math.PI / 6);
    const ay1 = y2 - headLen * Math.sin(angle - Math.PI / 6);
    const ax2 = x2 - headLen * Math.cos(angle + Math.PI / 6);
    const ay2 = y2 - headLen * Math.sin(angle + Math.PI / 6);
    const head = document.createElementNS(SVG_NS, 'polygon');
    head.setAttribute('points', `${x2},${y2} ${ax1},${ay1} ${ax2},${ay2}`);
    head.setAttribute('fill', color);
    whiteboardSvg.appendChild(head);
    createdEls.push(head);

    if (cmd.text) {
      const lbl = document.createElement('div');
      lbl.className = 'wb-label-pill';
      lbl.style.left = toPercent(mx);
      lbl.style.top = toPercent(Math.max(40, my));
      lbl.style.setProperty('--wb-color', color);
      lbl.textContent = cmd.text;
      whiteboardLayer.appendChild(lbl);
      createdEls.push(lbl);
    }
  } else if (cmd.action === 'circle') {
    const cx = Math.max(0, Math.min(1000, cmd.x ?? 500));
    const cy = Math.max(0, Math.min(1000, cmd.y ?? 500));
    const rx = Math.max(18, Math.min(300, (cmd.width ?? 90) / 2));
    const ry = Math.max(18, Math.min(300, (cmd.height ?? 90) / 2));

    const ellipse = document.createElementNS(SVG_NS, 'ellipse');
    ellipse.setAttribute('cx', String(cx));
    ellipse.setAttribute('cy', String(cy));
    ellipse.setAttribute('rx', String(rx));
    ellipse.setAttribute('ry', String(ry));
    ellipse.setAttribute('class', 'wb-shape');
    ellipse.setAttribute('stroke', color);
    whiteboardSvg.appendChild(ellipse);
    createdEls.push(ellipse);

    if (cmd.text) {
      const lbl = document.createElement('div');
      lbl.className = 'wb-label-pill';
      lbl.style.left = toPercent(cx);
      lbl.style.top = toPercent(Math.max(30, cy - ry));
      lbl.style.setProperty('--wb-color', color);
      lbl.textContent = cmd.text;
      whiteboardLayer.appendChild(lbl);
      createdEls.push(lbl);
    }
  } else if (cmd.action === 'box') {
    const bx = Math.max(0, Math.min(980, cmd.x ?? 350));
    const by = Math.max(0, Math.min(980, cmd.y ?? 300));
    const bw = Math.max(30, Math.min(1000 - bx, cmd.width ?? 220));
    const bh = Math.max(30, Math.min(1000 - by, cmd.height ?? 140));

    const rectEl = document.createElementNS(SVG_NS, 'rect');
    rectEl.setAttribute('x', String(bx));
    rectEl.setAttribute('y', String(by));
    rectEl.setAttribute('width', String(bw));
    rectEl.setAttribute('height', String(bh));
    rectEl.setAttribute('rx', '12');
    rectEl.setAttribute('class', 'wb-shape');
    rectEl.setAttribute('stroke', color);
    whiteboardSvg.appendChild(rectEl);
    createdEls.push(rectEl);

    if (cmd.text || cmd.title) {
      const lbl = document.createElement('div');
      lbl.className = 'wb-label-pill';
      lbl.style.left = toPercent(bx + bw / 2);
      lbl.style.top = toPercent(Math.max(30, by));
      lbl.style.setProperty('--wb-color', color);
      lbl.textContent = cmd.title ?? cmd.text ?? '';
      whiteboardLayer.appendChild(lbl);
      createdEls.push(lbl);
    }
  } else if (cmd.action === 'note' || cmd.action === 'diagram') {
    const cx = Math.max(180, Math.min(820, cmd.x ?? 500));
    const cy = Math.max(180, Math.min(820, cmd.y ?? 420));
    const card = document.createElement('div');
    card.className = 'wb-card';
    card.style.left = toPercent(cx);
    card.style.top = toPercent(cy);

    if (cmd.title) {
      const header = document.createElement('div');
      header.className = 'wb-card-header';
      const dot = document.createElement('span');
      dot.className = 'wb-card-dot';
      const titleText = document.createElement('span');
      titleText.textContent = cmd.title;
      header.append(dot, titleText);
      card.appendChild(header);
    }

    if (cmd.action === 'diagram' && Array.isArray(cmd.nodes) && cmd.nodes.length > 0) {
      const flow = document.createElement('div');
      flow.className = 'wb-diagram-flow';
      cmd.nodes.forEach((nodeLabel, idx) => {
        const nodeEl = document.createElement('div');
        nodeEl.className = 'wb-node';
        nodeEl.textContent = nodeLabel;
        flow.appendChild(nodeEl);
        if (idx < cmd.nodes!.length - 1) {
          const arr = document.createElement('span');
          arr.className = 'wb-flow-arrow';
          arr.textContent = '→';
          flow.appendChild(arr);
        }
      });
      card.appendChild(flow);
    }

    if (cmd.text) {
      const body = document.createElement('div');
      body.className = 'wb-card-body';
      body.textContent = cmd.text;
      card.appendChild(body);
    }

    whiteboardLayer.appendChild(card);
    createdEls.push(card);
  }

  const ttl = cmd.ttlMs ?? 12000;
  if (ttl > 0 && createdEls.length > 0) {
    window.setTimeout(() => {
      for (const el of createdEls) el.remove();
      checkEmptyAndHide();
    }, ttl);
  }
}

function clearAll(): void {
  whiteboardSvg.innerHTML = '';
  whiteboardLayer.innerHTML = '';
  highlightsLayer.innerHTML = '';
  annotationsLayer.innerHTML = '';
  ripplesLayer.innerHTML = '';
  aiCursorEl.classList.add('hidden');
  captionContainer.innerHTML = '';
  cardContainer.innerHTML = '';
}

window.astraOverlay.onHighlightBox(renderHighlightBox);
window.astraOverlay.onClickRipple(renderClickRipple);
window.astraOverlay.onAiCursor(renderAiCursor);
window.astraOverlay.onAnnotation(renderAnnotation);
window.astraOverlay.onWhiteboard(renderWhiteboard);
window.astraOverlay.onCaption(renderCaption);
window.astraOverlay.onShowApproval(renderApprovalCard);
window.astraOverlay.onShowClarification(renderClarificationCard);
window.astraOverlay.onClear(clearAll);
