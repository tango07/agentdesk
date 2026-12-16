// The agent loop: stream a reply, run any requested tools, feed results back, repeat.
const Anthropic = require('@anthropic-ai/sdk');

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);
const CACHEABLE = new Set(['text', 'tool_use', 'tool_result', 'image', 'document']);

function isRetryable(err) {
  if (!err) return false;
  if (err.name === 'APIUserAbortError' || err.name === 'AbortError') return false;
  if (RETRYABLE_STATUS.has(err.status)) return true;
  if (err.name === 'APIConnectionError' || err.name === 'APIConnectionTimeoutError') return true;
  const msg = String(err.message || '');
  return /overloaded|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|network|fetch failed|terminated/i.test(msg);
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal && signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() { if (signal) signal.removeEventListener('abort', done); clearTimeout(t); resolve(); }
    if (signal) signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Prompt caching. Returns copies (the stored conversation is never modified) with cache breakpoints on the
 * system prompt, the last tool definition, and the last content block of the conversation. Each turn then only
 * pays full price for what was added since the previous turn.
 */
function withCaching(system, tools, messages) {
  const eph = { type: 'ephemeral' };
  const sys = system ? [{ type: 'text', text: system, cache_control: eph }] : undefined;
  const tls = tools && tools.length ? tools.map((t, i) => (i === tools.length - 1 ? { ...t, cache_control: eph } : t)) : tools;
  let msgs = messages;
  const last = messages[messages.length - 1];
  if (last) {
    let content = last.content;
    if (typeof content === 'string') {
      if (content) content = [{ type: 'text', text: content, cache_control: eph }];
    } else if (Array.isArray(content) && content.length) {
      const b = content[content.length - 1];
      if (b && CACHEABLE.has(b.type) && !(b.type === 'text' && !b.text)) {
        content = [...content.slice(0, -1), { ...b, cache_control: eph }];
      }
    }
    msgs = [...messages.slice(0, -1), { ...last, content }];
  }
  return { system: sys, tools: tls, messages: msgs };
}

/**
 * Context management for long agent runs. Old tool outputs (file contents, command logs, search results)
 * are the bulk of a long chat and are rarely needed again. When the conversation grows past a budget, every
 * large tool result older than the last few tool rounds is marked `cleared`; requests then send a short stub
 * instead of the text. The saved chat keeps the full output (for display), and the marking is permanent, so
 * the request prefix only changes once per trim and prompt caching keeps working in between.
 * Returns { messages: copies safe to send, cleared: number newly marked }.
 */
function manageContext(messages, { budgetChars = 420000, keepRecent = 4, minChars = 1500 } = {}) {
  const size = JSON.stringify(messages).length;
  let cleared = 0, freed = 0;
  if (size > budgetChars) {
    const rounds = [];   // indexes of user messages that carry tool results
    messages.forEach((m, i) => { if (m.role === 'user' && Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_result')) rounds.push(i); });
    for (const i of rounds.slice(0, Math.max(0, rounds.length - keepRecent))) {
      for (const b of messages[i].content) {
        if (b.type === 'tool_result' && !b.cleared && typeof b.content === 'string' && b.content.length > minChars) {
          b.cleared = b.content.length; cleared++; freed += b.content.length;
        }
      }
    }
  }
  // copies for the request; the internal `cleared` marker never reaches the API
  const out = messages.map((m) => {
    if (m.role !== 'user' || !Array.isArray(m.content) || !m.content.some((b) => b.type === 'tool_result' && b.cleared)) return m;
    return {
      ...m,
      content: m.content.map((b) => {
        if (b.type !== 'tool_result' || !b.cleared) return b;
        const { cleared: n, ...rest } = b;
        return { ...rest, content: `[Earlier tool output cleared to save space (${n} characters). Run the tool again if you need it.]` };
      }),
    };
  });
  return { messages: out, cleared, freed };
}

function addUsage(total, u) {
  if (!u) return total;
  for (const k of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) {
    total[k] = (total[k] || 0) + (u[k] || 0);
  }
  return total;
}

/**
 * opts: { apiKey, model, maxTokens, system, messages (mutated), tools,
 *         runTool(block) -> {content,is_error}, onEvent(evt), signal, maxTurns, client?,
 *         isParallelSafe?(block) -> bool, maxRetries?, retryBaseMs?, cache? (default true) }
 */
async function runAgent(opts) {
  const client = opts.client || new Anthropic({ apiKey: opts.apiKey });
  const maxTurns = opts.maxTurns || 25;
  const maxRetries = opts.maxRetries == null ? 3 : opts.maxRetries;
  const retryBase = opts.retryBaseMs == null ? 1500 : opts.retryBaseMs;
  const usage = {};

  for (let turn = 0; turn < maxTurns; turn++) {
    if (opts.signal && opts.signal.aborted) return { stopped: true, usage };
    opts.onEvent({ type: 'turn_start' });

    // ---- one model call, retried on overloaded / rate limit / network errors ----
    let final;
    for (let attempt = 0; ; attempt++) {
      let streamed = false;
      try {
        const ctxm = manageContext(opts.messages, opts.context);
        if (ctxm.cleared) opts.onEvent({ type: 'context_trimmed', cleared: ctxm.cleared, chars: ctxm.freed });
        const req = opts.cache === false
          ? { system: opts.system, tools: opts.tools, messages: ctxm.messages }
          : withCaching(opts.system, opts.tools, ctxm.messages);
        const stream = client.messages.stream(
          { model: opts.model, max_tokens: opts.maxTokens || 8192, ...req },
          { signal: opts.signal }
        );
        stream.on('text', (t) => { streamed = true; opts.onEvent({ type: 'text', text: t }); });
        final = await stream.finalMessage();
        break;
      } catch (err) {
        if ((opts.signal && opts.signal.aborted) || attempt >= maxRetries || !isRetryable(err)) throw err;
        const delay = retryBase * 2 ** attempt;
        // discard: the partial text of the failed attempt is dropped from the screen; the retry streams it again
        opts.onEvent({ type: 'retry', attempt: attempt + 1, of: maxRetries, delayMs: delay, discard: streamed, reason: err.status ? `HTTP ${err.status}` : String(err.message || err).slice(0, 80) });
        await sleep(delay, opts.signal);
        if (opts.signal && opts.signal.aborted) throw err;
      }
    }

    addUsage(usage, final.usage);
    opts.onEvent({ type: 'usage', usage: final.usage || {}, total: { ...usage } });
    opts.messages.push({ role: 'assistant', content: final.content });

    // If the reply hit max_tokens in the middle of a tool call, that call's input is incomplete (for
    // write_file, a half-written file). It must never run; tell the model so it can retry in smaller pieces.
    const lastBlock = final.content[final.content.length - 1];
    const truncatedCall = final.stop_reason === 'max_tokens' && lastBlock && lastBlock.type === 'tool_use' ? lastBlock : null;

    if (final.stop_reason !== 'tool_use' && !truncatedCall) {
      return { stopped: false, stop_reason: final.stop_reason, usage };
    }

    // ---- run the requested tools; consecutive read-only ones run side by side ----
    const blocks = final.content.filter((b) => b.type === 'tool_use');
    const results = new Map();
    if (truncatedCall) {
      opts.onEvent({ type: 'tool_start', id: truncatedCall.id, name: truncatedCall.name, input: {} });
      const msg = 'This tool call was NOT run: your reply hit the maximum output length while writing it, so its input is incomplete. ' +
        'Retry in smaller pieces (for example create the file with a short first part, then add the rest with edit_file).';
      opts.onEvent({ type: 'tool_result', id: truncatedCall.id, content: msg, is_error: true });
      results.set(truncatedCall.id, { type: 'tool_result', tool_use_id: truncatedCall.id, content: msg, is_error: true });
    }
    const runOne = async (block) => {
      opts.onEvent({ type: 'tool_start', id: block.id, name: block.name, input: block.input });
      let r;
      try { r = await opts.runTool(block); }
      catch (e) { r = { content: `Tool failed: ${e && e.message ? e.message : e}`, is_error: true }; }
      if (!r || typeof r.content === 'undefined') r = { content: '(no output)', is_error: false };
      opts.onEvent({ type: 'tool_result', id: block.id, content: r.content, is_error: r.is_error, file: r.file });
      results.set(block.id, { type: 'tool_result', tool_use_id: block.id, content: r.content, is_error: !!r.is_error });
    };
    const safe = (b) => !!(opts.isParallelSafe && opts.isParallelSafe(b));
    for (let i = 0; i < blocks.length;) {
      if (opts.signal && opts.signal.aborted) break;
      if (results.has(blocks[i].id)) { i++; continue; }   // already answered (truncated call)
      if (safe(blocks[i])) {
        let j = i;
        while (j < blocks.length && safe(blocks[j])) j++;
        await Promise.all(blocks.slice(i, j).filter((b) => !results.has(b.id)).map(runOne));
        i = j;
      } else {
        await runOne(blocks[i]);
        i++;
      }
    }
    // Every tool_use must get a tool_result, or the next request is rejected with a 400.
    // Anything skipped because the user pressed Stop is closed with a "cancelled" result.
    const toolResults = blocks.map((b) => results.get(b.id) || {
      type: 'tool_result', tool_use_id: b.id, content: 'Cancelled: the user stopped the run before this tool ran.', is_error: true,
    });
    opts.messages.push({ role: 'user', content: toolResults });
  }
  return { stopped: false, stop_reason: 'max_turns', usage };
}

module.exports = { runAgent, withCaching, isRetryable, manageContext };
