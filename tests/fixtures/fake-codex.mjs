// Stand-in for `codex app-server --stdio`. The goal text selects its behaviour.
import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
let threads = 0, turns = 0, calls = 900;
const running = new Map();
const waiting = new Map();
const callTool = (threadId, turnId, tool, args) =>
  new Promise((resolve) => {
    const id = ++calls;
    waiting.set(id, resolve);
    send({ id, method: 'item/tool/call', params: { threadId, turnId, callId: 'x', tool, arguments: args } });
  });
const finish = (threadId, turnId, text, status = 'completed', error = null) => {
  if (text) send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', text } } });
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status, error } } });
  running.delete(turnId);
};
readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const m = JSON.parse(line);
  if (!m.method) return waiting.get(m.id)?.(m.result);
  const ok = (result) => send({ id: m.id, result });
  const p = m.params ?? {};
  if (m.method === 'initialize') return ok({});
  if (m.method === 'account/read') return ok({ account: { type: 'chatgpt' } });
  if (m.method === 'model/list') return ok({ data: [{ id: 'big' }, { id: 'small-mini' }] });
  if (m.method === 'thread/start' && !(p.isolatedDynamicTools && p.baseInstructions && p.developerInstructions)) {
    return send({ id: m.id, error: { message: 'pictures would not reach the model' } });
  }
  if (m.method === 'thread/start') return ok({ thread: { id: `t${++threads}:${p.model}` } });
  if (m.method === 'thread/unsubscribe') return ok({ status: 'unsubscribed' });
  if (m.method === 'turn/interrupt') {
    // Late, like the real server: the event arrives while the next goal is running.
    setTimeout(() => finish(p.threadId, p.turnId, 'old goal text', 'interrupted'), 120);
    return ok({});
  }
  if (m.method === 'turn/steer') {
    const turn = running.get(p.expectedTurnId);
    if (!turn) return send({ id: m.id, error: { message: 'no active turn' } });
    ok({ turnId: p.expectedTurnId });
    return turn(p.input[0].text);
  }
  if (m.method === 'turn/start') {
    const { threadId } = p;
    const turnId = `turn${++turns}`;
    const goal = p.input.find((i) => i.type === 'text').text;
    const own = goal.split('\n')[0]; // without the notes about earlier goals
    let steered = null;
    running.set(turnId, (t) => { steered?.(t); });
    ok({ turn: { id: turnId } });
    if (own.includes('FAIL')) return finish(threadId, turnId, '', 'failed', { message: 'limit reached' });
    if (own.includes('HANG')) return;
    if (own.includes('STEER')) {
      const words = new Promise((r) => { steered = r; });
      await callTool(threadId, turnId, 'click', { label: 'one' });
      return finish(threadId, turnId, `steered: ${await words}`);
    }
    if (own.includes('SLOW')) return setTimeout(() => finish(threadId, turnId, 'slow done'), 300);
    if (own.includes('STUCK') && !threadId.includes('big')) {
      for (;;) await callTool(threadId, turnId, 'click', { label: 'nope' });
    }
    if (own.includes('BATCH')) {
      await callTool(threadId, turnId, 'run_steps', { steps: [], done_message: 'x' });
      return setTimeout(() => finish(threadId, turnId, 'asked again'), 5000);
    }
    if (own.includes('HALF')) {
      const first = await callTool(threadId, turnId, 'finish', { said: 'cut it', all_done: false, left: 'delete the rest' });
      const told = first.contentItems[0].text;
      const again = { said: told, all_done: own.includes('HALF THEN ALL') || threadId.includes('big') };
      return void (await callTool(threadId, turnId, 'finish', again));
    }
    if (own.includes('TWO')) {
      const results = await Promise.all([
        callTool(threadId, turnId, 'click', { label: 'a' }),
        callTool(threadId, turnId, 'click', { label: 'b' })
      ]);
      return finish(threadId, turnId, results.map((r) => r.contentItems[0].text).join(','));
    }
    finish(threadId, turnId, `${threadId} got: ${goal}`);
  }
});
