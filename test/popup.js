// Tests for the "while you were away" popup: pure helpers always; the popup page itself when jsdom is available
// (it is not a dependency of the app; run with NODE_PATH pointing at a folder that has it, otherwise that part is skipped).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const N = require('../src/notify');

(async () => {
  // ---------- helpers ----------
  const msgs = [
    { role: 'user', content: 'first question' },
    { role: 'assistant', content: [{ type: 'text', text: 'old answer' }] },
    { role: 'user', content: 'do the thing' },
    { role: 'assistant', content: [{ type: 'text', text: 'Let me look.' }, { type: 'tool_use', id: 't', name: 'list_dir', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'files' }] },
    { role: 'assistant', content: [{ type: 'text', text: 'All done: **3 files** changed.' }] },
  ];
  assert.strictEqual(N.lastAssistantText(msgs), 'All done: **3 files** changed.', 'only the final reply, not earlier narration');
  assert.strictEqual(N.lastAssistantText([{ role: 'user', content: 'hi' }]), '', 'no reply yet');
  assert.strictEqual(N.lastAssistantText([{ role: 'user', content: 'x' }, { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'n', input: {} }] }]), '');
  assert.strictEqual(N.lastAssistantText(null), '');
  assert.strictEqual(N.snippet('short'), 'short');
  const long = N.snippet('word '.repeat(300), 100);
  assert(long.length <= 101 && long.endsWith('…') && !/\s…$/.test(long), long);
  assert.strictEqual(N.oneLine('# Title\n\n```js\nconst a = 1;\n```\nDone **now**'), 'Title [code] Done now');
  assert.strictEqual(N.describeEvent('approval', { title: 'T', description: 'Run: ls' }).status, 'Needs your permission');
  assert.strictEqual(N.describeEvent('done', { title: 'T', text: '' }).body, 'Done.');
  assert.strictEqual(N.normalizeMode('system'), 'system');
  assert.strictEqual(N.normalizeMode('garbage'), 'popup');
  assert.strictEqual(N.normalizeMode(undefined), 'popup');
  const w = (o) => ({ isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isFocused: () => true, ...o });
  assert.strictEqual(N.isAway(w()), false);
  assert.strictEqual(N.isAway(w({ isFocused: () => false })), true);
  assert.strictEqual(N.isAway(w({ isMinimized: () => true })), true);
  assert.strictEqual(N.isAway(w({ isVisible: () => false })), true);
  assert.strictEqual(N.isAway(null), true);
  assert.strictEqual(N.isAway(w({ isDestroyed: () => true })), true);

  // the popup bridge exposes only chat actions
  const bridge = fs.readFileSync(path.join(__dirname, '../preload-popup.js'), 'utf8');
  for (const forbidden of ['key:', 'settings:', 'attach:', 'folders:', 'skills:', 'plugins:', 'connectors:']) {
    assert(!bridge.includes(forbidden), 'popup bridge must not expose ' + forbidden);
  }

  // ---------- the popup page ----------
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); } catch { console.log('Popup helper tests passed (jsdom not installed: popup page test skipped)'); return; }

  const html = fs.readFileSync(path.join(__dirname, '../renderer/popup.html'), 'utf8').replace(/<script[^>]*><\/script>/g, '').replace(/<link[^>]*>/g, '');
  const dom = new JSDOM(html, { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const calls = [];
  const handlers = {};
  window.popupApi = {
    send: async (p) => { calls.push(['send', p]); return { ok: true }; },
    stop: (id) => calls.push(['stop', id]),
    respondApproval: (id, d) => calls.push(['respond', id, d]),
    openChat: (id) => calls.push(['open', id]),
    resize: (h) => calls.push(['resize', h]),
    hide: () => calls.push(['hide']),
    ready: () => calls.push(['ready']),
    onEvent: (cb) => { handlers.event = cb; },
    onCard: (cb) => { handlers.card = cb; },
    onClear: (cb) => { handlers.clear = cb; },
  };
  window.eval(fs.readFileSync(path.join(__dirname, '../renderer/markdown.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(__dirname, '../renderer/popup.js'), 'utf8'));
  const $ = (s) => window.document.querySelector(s);
  const $$ = (s) => [...window.document.querySelectorAll(s)];
  const tick = () => new Promise((r) => setTimeout(r, 30));
  const click = (label) => { const b = $$('button').find((x) => x.textContent === label); assert(b, 'no button: ' + label); b.click(); };

  assert(calls.some((c) => c[0] === 'ready'), 'popup announces it is ready');

  // a finished task
  handlers.card({ convoId: 'c1', title: 'Build the site', kind: 'done', text: 'All **done**.', theme: 'dark' });
  await tick();
  assert.strictEqual($$('.card').length, 1);
  assert.strictEqual($('.card-title').textContent, 'Build the site');
  assert.strictEqual($('.card-status').textContent, 'Finished');
  assert(/<strong>done<\/strong>/.test($('.card-body').innerHTML), 'markdown rendered');
  assert.strictEqual(window.document.documentElement.getAttribute('data-theme'), 'dark');
  assert(calls.some((c) => c[0] === 'resize'), 'asked the window to fit the content');

  // model output can never inject markup
  handlers.card({ convoId: 'c1', title: 'x', kind: 'done', text: '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>' });
  await tick();
  assert.strictEqual($$('.card-body img, .card-body script').length, 0, 'HTML from the model is escaped');
  assert(!window.pwned);
  handlers.card({ convoId: 'c1', title: 'Build the site', kind: 'done', text: 'All done.' });

  // reply from the popup: streams, then finishes
  const input = $('.reply textarea');
  input.value = 'now add a footer';
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await tick();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls.find((c) => c[0] === 'send')[1])), { convoId: 'c1', text: 'now add a footer' });
  assert.strictEqual($('.card-status').textContent, 'Working…');
  assert($('.card').classList.contains('running'));
  assert($$('button').some((b) => b.textContent === 'Stop'));
  assert.strictEqual($('.reply textarea').disabled, true, 'cannot send twice while working');
  handlers.event({ convoId: 'c1', type: 'turn_start' });
  handlers.event({ convoId: 'c1', type: 'text', text: 'Adding ' });
  handlers.event({ convoId: 'c1', type: 'text', text: 'the footer' });
  await tick();
  assert(/Adding the footer/.test($('.card-body').textContent));
  assert(/You: now add a footer/.test($('.card-body').textContent));
  handlers.event({ convoId: 'c1', type: 'tool_start', name: 'write_file' });
  assert(/Using write_file/.test($('.card-status').textContent));
  click('Stop');
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'stop'), [['stop', 'c1']]);
  handlers.event({ convoId: 'c1', type: 'done', finalText: 'Footer added.' });
  await tick();
  assert.strictEqual($('.card-status').textContent, 'Finished');
  assert(/Footer added\./.test($('.card-body').textContent));
  assert.strictEqual($('.reply textarea').disabled, false);
  handlers.event({ convoId: 'someone-else', type: 'text', text: 'ignored' });   // events for chats without a card are ignored

  // a permission request: Allow
  handlers.card({ convoId: 'c2', title: 'Refactor', kind: 'approval', approval: { id: 'ap1', name: 'edit_file', description: 'Edit src/a.js', diff: '  keep\n- old\n+ new\n@@\n  tail', input: {} } });
  await tick();
  assert.strictEqual($$('.card').length, 2);
  const card2 = $$('.card')[0];
  assert(card2.classList.contains('attn'), 'newest card on top, flagged as needing you');
  assert(/Needs your permission/.test(card2.textContent) && /Edit src\/a\.js/.test(card2.textContent));
  assert.strictEqual(card2.querySelectorAll('.diff .add').length, 1);
  assert.strictEqual(card2.querySelectorAll('.diff .del').length, 1);
  assert.strictEqual(card2.querySelector('.reply').style.display, 'none', 'no reply box while a decision is pending');
  click('Allow');
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'respond'), [['respond', 'ap1', 'allow']]);
  await tick();
  assert(card2.classList.contains('running'), 'card goes back to "working" after you decide');

  // dangerous command is flagged, and Deny works
  handlers.card({ convoId: 'c3', title: 'Cleanup', kind: 'approval', approval: { id: 'ap2', name: 'run_command', description: 'Run: rm -rf build', input: { command: 'rm -rf build' }, warning: 'This command deletes files recursively or forcibly.' } });
  await tick();
  const card3 = $$('.card')[0];
  assert(card3.querySelector('.warning') && /deletes files/.test(card3.querySelector('.warning').textContent));
  assert(/rm -rf build/.test(card3.querySelector('pre').textContent));
  click('Deny');
  assert.deepStrictEqual(calls.filter((c) => c[0] === 'respond').pop(), ['respond', 'ap2', 'deny']);

  // approved in the main window instead: the popup card updates by itself
  handlers.card({ convoId: 'c4', title: 'Other', kind: 'approval', approval: { id: 'ap3', name: 'write_file', description: 'Write x', input: { content: 'hi' } } });
  await tick();
  assert($$('.card')[0].classList.contains('attn'));
  handlers.event({ convoId: 'c4', type: 'approval_resolved', id: 'ap3' });
  await tick();
  assert(!$$('.card')[0].classList.contains('attn'));

  // only the newest three cards are kept
  assert.strictEqual($$('.card').length, 3);

  // folder access without a path can only be answered in the app
  handlers.card({ convoId: 'c5', title: 'Folders', kind: 'folder_request', approval: { id: 'ap4', description: 'A folder — need to save a file' } });
  await tick();
  assert($$('button').some((b) => b.textContent === 'Choose folder in app…'));
  assert(!$$('button').some((b) => b.textContent === 'Allow this folder'));

  // open in the app + dismissing the last card hides the window
  click('Open in AgentDesk');
  assert.strictEqual(calls.filter((c) => c[0] === 'open').pop()[1], 'c5');
  while ($$('.x').length) $('.x').click();
  assert(calls.some((c) => c[0] === 'hide'), 'closing every card hides the popup window');

  // main window came back: everything is cleared
  handlers.card({ convoId: 'c6', title: 'Again', kind: 'done', text: 'ok' });
  handlers.clear();
  assert.strictEqual($$('.card').length, 0);

  // an error from a reply is shown, not swallowed
  window.popupApi.send = async () => ({ error: 'No API key set.' });
  handlers.card({ convoId: 'c7', title: 'Err', kind: 'done', text: 'ok' });
  $('.reply textarea').value = 'hello';
  $('.reply button').click();
  await tick();
  assert.strictEqual($('.card-status').textContent, 'Something went wrong');
  assert(/No API key/.test($('.card-body').textContent));

  console.log('Popup tests passed');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
