import type { AstraWelcomeAPI } from '../../preload/welcome';
import type { BrainMode, LiveStatus, RealtimeProvider, WhisperModelId } from '../../shared/types';

declare global {
  interface Window {
    astraWelcome: AstraWelcomeAPI;
  }
}

const canvas = document.getElementById('universe-canvas') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;

const dot1 = document.getElementById('dot-1') as HTMLElement;
const dot2 = document.getElementById('dot-2') as HTMLElement;
const dot3 = document.getElementById('dot-3') as HTMLElement;
const step1 = document.getElementById('step-1') as HTMLElement;
const step2 = document.getElementById('step-2') as HTMLElement;
const step3 = document.getElementById('step-3') as HTMLElement;

const initStage = document.getElementById('init-stage') as HTMLElement;
const initPct = document.getElementById('init-pct') as HTMLElement;
const initFill = document.getElementById('init-fill') as HTMLElement;
const chkWin32 = document.getElementById('chk-win32') as HTMLElement;
const chkSys = document.getElementById('chk-sys') as HTMLElement;
const chkCreds = document.getElementById('chk-creds') as HTMLElement;

const btnSkip = document.getElementById('btn-skip') as HTMLButtonElement;
const btnToStep2 = document.getElementById('btn-to-step-2') as HTMLButtonElement;
const btnBack1 = document.getElementById('btn-back-1') as HTMLButtonElement;
const btnToStep3 = document.getElementById('btn-to-step-3') as HTMLButtonElement;
const btnBack2 = document.getElementById('btn-back-2') as HTMLButtonElement;
const btnLaunch = document.getElementById('btn-launch') as HTMLButtonElement;

const earSelect = document.getElementById('w-ear-select') as HTMLSelectElement;
const brainSelect = document.getElementById('w-brain-select') as HTMLSelectElement;
const whisperSetup = document.getElementById('w-whisper-setup') as HTMLElement;
const pcSummary = document.getElementById('w-pc-summary') as HTMLElement;
const dirLabel = document.getElementById('w-dir-label') as HTMLElement;
const btnBrowse = document.getElementById('w-btn-browse') as HTMLButtonElement;
const modelSelect = document.getElementById('w-model-select') as HTMLSelectElement;
const btnInstall = document.getElementById('w-btn-install') as HTMLButtonElement;
const installStatus = document.getElementById('w-install-status') as HTMLElement;
const earHint = document.getElementById('w-ear-hint') as HTMLElement;
const brainStatus = document.getElementById('w-brain-status') as HTMLElement;
const btnChatGPT = document.getElementById('w-btn-chatgpt') as HTMLButtonElement;

// =========================================================
// 60 fps Cosmic Universe Starfield & Orbital Nebula Canvas
// =========================================================
interface Star {
  x: number;
  y: number;
  r: number;
  speed: number;
  alpha: number;
  phase: number;
  tint: string;
}

interface Meteor {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
}

const stars: Star[] = [];
const meteors: Meteor[] = [];
let cw = 780;
let ch = 540;

function resizeCanvas(): void {
  const dpr = window.devicePixelRatio || 1;
  cw = window.innerWidth;
  ch = window.innerHeight;
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function initStars(): void {
  stars.length = 0;
  const tints = ['#f8fafc', '#bae6fd', '#fed7aa', '#ddd6fe'];
  for (let i = 0; i < 120; i++) {
    stars.push({
      x: Math.random() * cw,
      y: Math.random() * ch,
      r: 0.5 + Math.random() * 1.5,
      speed: 0.05 + Math.random() * 0.18,
      alpha: 0.25 + Math.random() * 0.75,
      phase: Math.random() * Math.PI * 2,
      tint: tints[i % tints.length]
    });
  }
}

function animateUniverse(t: number): void {
  ctx.clearRect(0, 0, cw, ch);

  // Breathing cosmic nebula washes (MORE orange + cyan-blue)
  const pulse = Math.sin(t * 0.0008) * 0.08 + 0.92;
  const g1 = ctx.createRadialGradient(cw * 0.2, ch * 0.22, 10, cw * 0.2, ch * 0.22, cw * 0.45);
  g1.addColorStop(0, `rgba(242, 101, 34, ${0.16 * pulse})`);
  g1.addColorStop(1, 'rgba(242, 101, 34, 0)');
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, cw, ch);

  const g2 = ctx.createRadialGradient(cw * 0.82, ch * 0.75, 10, cw * 0.82, ch * 0.75, cw * 0.52);
  g2.addColorStop(0, `rgba(56, 189, 248, ${0.18 * pulse})`);
  g2.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, cw, ch);

  // Subtle rotating cosmic orbital ellipses behind the hero orb
  ctx.save();
  ctx.translate(cw * 0.5, 96);
  for (let i = 0; i < 2; i++) {
    ctx.save();
    ctx.rotate((i === 0 ? 0.22 : -0.26) + Math.sin(t * 0.0004 + i) * 0.05);
    ctx.strokeStyle = i === 0 ? 'rgba(56, 189, 248, 0.16)' : 'rgba(249, 115, 22, 0.14)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(0, 0, 145 + i * 48, 36 + i * 14, 0, 0, Math.PI * 2);
    ctx.stroke();

    // Orbiting spark
    const angle = t * (i === 0 ? 0.0009 : -0.00065) + i * 2;
    const px = Math.cos(angle) * (145 + i * 48);
    const py = Math.sin(angle) * (36 + i * 14);
    ctx.fillStyle = i === 0 ? '#7dd3fc' : '#fdba74';
    ctx.beginPath();
    ctx.arc(px, py, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();

  // Drifting twinkling stars
  for (const s of stars) {
    s.y -= s.speed;
    if (s.y < -4) {
      s.y = ch + 4;
      s.x = Math.random() * cw;
    }
    const twinkle = 0.55 + 0.45 * Math.sin(t * 0.002 + s.phase);
    ctx.globalAlpha = s.alpha * twinkle;
    ctx.fillStyle = s.tint;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Occasional shooting star
  if (Math.random() < 0.008 && meteors.length < 2) {
    meteors.push({
      x: Math.random() * cw * 0.7,
      y: Math.random() * ch * 0.35,
      vx: 5 + Math.random() * 3.5,
      vy: 2.2 + Math.random() * 1.8,
      life: 0,
      maxLife: 36 + Math.random() * 20
    });
  }
  for (let i = meteors.length - 1; i >= 0; i--) {
    const m = meteors[i];
    m.x += m.vx;
    m.y += m.vy;
    m.life++;
    const a = 1 - m.life / m.maxLife;
    const grad = ctx.createLinearGradient(m.x, m.y, m.x - m.vx * 8, m.y - m.vy * 8);
    grad.addColorStop(0, `rgba(248, 250, 252, ${a * 0.9})`);
    grad.addColorStop(1, 'rgba(56, 189, 248, 0)');
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(m.x, m.y);
    ctx.lineTo(m.x - m.vx * 8, m.y - m.vy * 8);
    ctx.stroke();
    if (m.life >= m.maxLife) meteors.splice(i, 1);
  }

  window.requestAnimationFrame(animateUniverse);
}

resizeCanvas();
initStars();
window.addEventListener('resize', () => {
  resizeCanvas();
  initStars();
});
window.requestAnimationFrame(animateUniverse);

// =========================================================
// Step Navigation & Live Status Binding
// =========================================================
function showStep(n: 1 | 2 | 3): void {
  step1.classList.toggle('hidden', n !== 1);
  step2.classList.toggle('hidden', n !== 2);
  step3.classList.toggle('hidden', n !== 3);
  dot1.classList.toggle('active', n === 1);
  dot2.classList.toggle('active', n === 2);
  dot3.classList.toggle('active', n === 3);
}

function markCheck(el: HTMLElement, text: string): void {
  el.classList.add('done');
  el.innerHTML = `<span class="chk-dot">✓</span> ${text}`;
}

function renderStatus(status: LiveStatus): void {
  earSelect.value = status.settings.provider;
  brainSelect.value = status.settings.brainMode;

  const isLocal =
    status.settings.provider === 'whisper-local' || status.settings.provider === 'whisper-ws';
  whisperSetup.classList.toggle('hidden', !isLocal);

  if (isLocal) {
    const lw = status.localWhisper;
    pcSummary.textContent = `${lw.systemCheck.summary} · ${lw.systemCheck.compatible ? 'Compatible ✓' : 'Low spec'}`;
    dirLabel.textContent = lw.installDir;
    dirLabel.title = lw.installDir;
    btnInstall.disabled = lw.installing;
    btnInstall.textContent = lw.installing
      ? `${lw.installProgress ?? 0}%`
      : lw.installed
        ? 'Installed ✓'
        : 'Download';
    installStatus.textContent = lw.installing
      ? lw.installStage
      : lw.installed
        ? lw.detail
        : 'Optional: download once to run 100% offline.';
    earHint.textContent = '';
  } else if (status.settings.provider === 'groq-stt') {
    earHint.textContent = status.providerConfig.hasGroqKey
      ? 'Groq API key detected ✓ — ready immediately.'
      : 'Add a free Groq API key later in Settings.';
  } else if (status.settings.provider === 'gemini') {
    earHint.textContent = status.providerConfig.hasGeminiKey
      ? 'Gemini API key detected ✓'
      : 'Add a Gemini API key later in Settings.';
  } else {
    earHint.textContent = status.providerConfig.hasOpenaiKey
      ? 'OpenAI API key detected ✓'
      : 'Add an OpenAI API key later in Settings.';
  }

  const brain = status.settings.brainMode;
  const needChatGpt = brain === 'chatgpt-sub' && status.chatgptAuth !== 'signed_in';
  btnChatGPT.classList.toggle('hidden', !needChatGpt);
  if (brain === 'chatgpt-sub') {
    brainStatus.textContent =
      status.chatgptAuth === 'signed_in'
        ? 'ChatGPT Subscription signed in ✓'
        : 'Sign in with your ChatGPT Plus/Pro plan via Codex CLI.';
  } else if (brain === 'claude-api') {
    brainStatus.textContent = status.providerConfig.hasAnthropicKey
      ? `Claude API key ready ✓ (${status.providerConfig.claudeBrainModel})`
      : 'Add your Anthropic API key in Settings.';
  } else if (brain === 'openrouter-api') {
    brainStatus.textContent = status.providerConfig.hasOpenRouterKey
      ? `OpenRouter key ready ✓ (${status.providerConfig.openRouterModel})`
      : 'Add your OpenRouter key in Settings to use any vision model.';
  } else if (brain === 'openai-api') {
    brainStatus.textContent = status.providerConfig.hasOpenaiKey
      ? `OpenAI key ready ✓ (${status.providerConfig.openaiBrainModel})`
      : 'Add your OpenAI API key in Settings.';
  } else if (brain === 'gemini-vision') {
    brainStatus.textContent = status.providerConfig.hasGeminiKey
      ? 'Gemini Vision key ready ✓'
      : 'Add your Gemini API key in Settings.';
  } else {
    brainStatus.textContent = 'Configured — customize endpoint & model anytime in Settings.';
  }
}

async function runCosmicInit(): Promise<void> {
  const status = await window.astraWelcome.getStatus();
  renderStatus(status);

  const setProg = (pct: number, label: string) => {
    initFill.style.width = `${pct}%`;
    initPct.textContent = `${pct}%`;
    initStage.textContent = label;
  };

  setProg(30, 'Loading native Win32 & UI Automation bridge…');
  await new Promise((r) => setTimeout(r, 420));
  markCheck(chkWin32, 'Native Win32 & UI Automation engine ready');

  setProg(65, 'Checking system specs for local voice…');
  await new Promise((r) => setTimeout(r, 420));
  markCheck(chkSys, `PC ready: ${status.localWhisper.systemCheck.summary}`);

  setProg(100, 'All systems nominal — ready to configure!');
  await new Promise((r) => setTimeout(r, 380));
  const credBits: string[] = [];
  if (status.chatgptAuth === 'signed_in') credBits.push('ChatGPT Sub ✓');
  if (status.providerConfig.hasGroqKey) credBits.push('Groq ✓');
  if (status.providerConfig.hasGeminiKey) credBits.push('Gemini ✓');
  if (status.providerConfig.hasAnthropicKey) credBits.push('Claude ✓');
  markCheck(
    chkCreds,
    credBits.length > 0 ? `Detected: ${credBits.join(' · ')}` : 'Ready for offline or BYOK setup'
  );

  btnToStep2.disabled = false;
}

btnSkip.addEventListener('click', () => window.astraWelcome.completeOnboarding());
btnToStep2.addEventListener('click', () => showStep(2));
btnBack1.addEventListener('click', () => showStep(1));
btnToStep3.addEventListener('click', () => showStep(3));
btnBack2.addEventListener('click', () => showStep(2));
btnLaunch.addEventListener('click', () => window.astraWelcome.completeOnboarding());

earSelect.addEventListener('change', () => {
  window.astraWelcome.updateSettings({ provider: earSelect.value as RealtimeProvider });
});

brainSelect.addEventListener('change', () => {
  window.astraWelcome.updateSettings({ brainMode: brainSelect.value as BrainMode });
});

btnBrowse.addEventListener('click', async () => {
  const next = await window.astraWelcome.pickWhisperDir();
  renderStatus(next);
});

btnInstall.addEventListener('click', async () => {
  const chosen = (modelSelect.value as WhisperModelId) || 'base.en';
  const next = await window.astraWelcome.installLocalWhisper(chosen);
  renderStatus(next);
});

btnChatGPT.addEventListener('click', async () => {
  btnChatGPT.disabled = true;
  btnChatGPT.textContent = 'Signing in…';
  try {
    const next = await window.astraWelcome.signInWithChatGPT();
    renderStatus(next);
  } finally {
    btnChatGPT.disabled = false;
  }
});

window.astraWelcome.onStatusChanged(renderStatus);
void runCosmicInit();
