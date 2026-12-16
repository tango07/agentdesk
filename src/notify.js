// Pure helpers for "tell me when it's done" notifications (no Electron here, so they can be tested).

/** The assistant's last text reply: the text blocks after the most recent real user message. */
function lastAssistantText(messages) {
  if (!Array.isArray(messages)) return '';
  const isRealUser = (m) => m.role === 'user' && (typeof m.content === 'string' || !m.content.some((b) => b.type === 'tool_result'));
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) if (isRealUser(messages[i])) { start = i + 1; break; }
  const parts = [];
  for (const m of messages.slice(start)) {
    if (m.role !== 'assistant') continue;
    const text = typeof m.content === 'string' ? m.content
      : (m.content || []).filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n');
    if (text.trim()) parts.push(text.trim());
  }
  // the final message is what the user wants to see; earlier narration ("Let me look at the files…") is noise
  return parts.length ? parts[parts.length - 1] : '';
}

function snippet(text, max = 600) {
  const t = String(text || '').trim();
  return t.length > max ? t.slice(0, max).replace(/\s+\S*$/, '') + '…' : t;
}

/** One line for a system notification body. */
function oneLine(text, max = 140) {
  return snippet(String(text || '').replace(/```[\s\S]*?```/g, ' [code] ').replace(/[#*_`>]/g, '').replace(/\s+/g, ' '), max);
}

/** What the popup/notification should say for each kind of event. */
function describeEvent(kind, { title, text, description } = {}) {
  switch (kind) {
    case 'done': return { heading: title || 'Chat', status: 'Finished', body: snippet(text) || 'Done.' };
    case 'error': return { heading: title || 'Chat', status: 'Something went wrong', body: snippet(text, 400) };
    case 'approval': return { heading: title || 'Chat', status: 'Needs your permission', body: description || '' };
    case 'folder_request': return { heading: title || 'Chat', status: 'Wants folder access', body: description || '' };
    default: return { heading: title || 'Chat', status: '', body: '' };
  }
}

/** Is the user away from the main window? (pass anything with the usual BrowserWindow methods) */
function isAway(win) {
  if (!win || (win.isDestroyed && win.isDestroyed())) return true;
  return !win.isVisible() || win.isMinimized() || !win.isFocused();
}

const NOTIFY_MODES = ['popup', 'system', 'off'];
const normalizeMode = (m) => (NOTIFY_MODES.includes(m) ? m : 'popup');

module.exports = { lastAssistantText, snippet, oneLine, describeEvent, isAway, normalizeMode, NOTIFY_MODES };
