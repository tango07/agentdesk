// Tools the agent can call. File access is limited to folders the user has granted.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { exec } = require('child_process');
const { unifiedDiff } = require('./diff');
const { commandInfo } = require('./policy');

const MAX_READ = 100 * 1024;
const MAX_OUT = 30 * 1024;

const toolDefs = [
  {
    name: 'request_folder_access',
    description:
      'Ask the user to grant access to a folder on their computer (for example ~/Desktop or ~/Documents/project). ' +
      'Call this whenever you need to read or create files somewhere you do not have access yet. ' +
      'The user sees a permission prompt and may approve, pick a different folder, or deny. ' +
      'Once granted, use absolute paths inside that folder with the file tools.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Folder you want access to, e.g. "~/Desktop". Omit to let the user pick.' },
        reason: { type: 'string', description: 'One short sentence on why you need it.' },
      },
      required: ['reason'],
    },
  },
  {
    name: 'list_dir',
    description: 'List files and folders in a directory. Relative paths are relative to the primary workspace folder; absolute paths must be inside a granted folder.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'read_file',
    description:
      'Read a UTF-8 text file inside a granted folder. Returns up to 100KB. For larger files, or to read one section, ' +
      'pass offset (1-based first line) and limit (number of lines); the result says how many lines the file has.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        offset: { type: 'integer', description: '1-based line to start from' },
        limit: { type: 'integer', description: 'Maximum number of lines to return' },
      },
      required: ['path'],
    },
  },
  {
    name: 'grep',
    description:
      'Search file contents with a regular expression (JavaScript syntax) inside a granted folder. Skips node_modules, .git, ' +
      'binary files and symlinks. Returns "path:line: text" matches.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression to search for' },
        path: { type: 'string', description: 'Folder or file to search (default: the primary workspace)' },
        glob: { type: 'string', description: 'Only search files matching this glob, e.g. "**/*.js"' },
        case_insensitive: { type: 'boolean' },
        max_results: { type: 'integer', description: 'Default 100' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'glob',
    description: 'Find files by name pattern (e.g. "src/**/*.test.js", "*.md") inside a granted folder. Skips node_modules and .git.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        path: { type: 'string', description: 'Folder to search (default: the primary workspace)' },
        max_results: { type: 'integer', description: 'Default 200' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file inside a granted folder. Parent folders are created. Requires user approval.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Replace one exact occurrence of old_string with new_string in a file. Fails if old_string is missing or not unique, unless replace_all is true. Requires user approval.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string' },
        new_string: { type: 'string' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence instead of requiring a unique match' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command with the primary workspace folder as the working directory (2 minute timeout). Requires user approval.',
    input_schema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
  },
  {
    name: 'load_skill',
    description: 'Load the full instructions of a skill by name. Call this when a skill in the available list matches the task.',
    input_schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
];

const NEEDS_APPROVAL = new Set(['write_file', 'edit_file', 'run_command']);

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (typeof p === 'string' && (p.startsWith('~/') || p.startsWith('~\\'))) return path.join(os.homedir(), p.slice(2));
  return p;
}

function isInside(root, full) {
  return full === root || full.startsWith(root + path.sep);
}

// The path with every symlink resolved. For paths that don't exist yet (a file about to be created)
// the nearest existing ancestor is resolved and the missing tail is appended. A dangling symlink is
// refused, because writing through it would create a file wherever it points.
function realish(p) {
  let cur = p;
  const tail = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(cur), ...tail.reverse());
    } catch (e) {
      let isLink = false;
      try { isLink = fs.lstatSync(cur).isSymbolicLink(); } catch {}
      if (isLink) throw new Error(`Not allowed: ${cur} is a broken symbolic link.`);
      const parent = path.dirname(cur);
      if (parent === cur) return p;
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

// roots: array of granted folders; roots[0] is the primary workspace used for relative paths.
// Containment is checked on real paths, so a symlink inside a granted folder cannot lead outside it.
function resolveInside(roots, p) {
  if (!roots || roots.length === 0) {
    throw new Error('No folder access yet. Call request_folder_access to ask the user for a folder.');
  }
  const resolvedRoots = roots.map((r) => path.resolve(r));
  const input = expandHome(p || '.');
  const full = path.isAbsolute(input) ? path.resolve(input) : path.resolve(resolvedRoots[0], input);
  const real = realish(full);
  const ok = resolvedRoots.some((r) => isInside(r, full) && isInside(realish(r), real));
  if (!ok) {
    const viaLink = resolvedRoots.some((r) => isInside(r, full));
    throw new Error(viaLink
      ? `Not allowed: ${full} resolves (through a symbolic link) to ${real}, which is outside the folders the user granted.`
      : `Not allowed: ${full} is outside the folders the user granted (${resolvedRoots.join(', ')}). Call request_folder_access to ask for it.`);
  }
  return full;
}

// Reading (never writing) is also allowed inside skill folders, so a skill can ship reference
// files and scripts that the assistant reads or runs by absolute path.
function resolveReadable(roots, readOnlyRoots, p) {
  try {
    return resolveInside(roots, p);
  } catch (err) {
    const input = expandHome(p || '');
    if (path.isAbsolute(input)) {
      const full = path.resolve(input);
      const real = realish(full);
      if ((readOnlyRoots || []).some((r) => isInside(path.resolve(r), full) && isInside(realish(path.resolve(r)), real))) return full;
    }
    throw err;
  }
}

function truncate(s, n = MAX_OUT) {
  return s.length > n ? s.slice(0, n) + `\n...[truncated ${s.length - n} chars]` : s;
}

function describe(name, input) {
  switch (name) {
    case 'write_file': return `Write ${input.path} (${(input.content || '').length} chars)`;
    case 'edit_file': return `Edit ${input.path}`;
    case 'run_command': return `Run: ${input.command}`;
    default: return name;
  }
}

// ---------- search helpers ----------
const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '.DS_Store']);

function globToRegex(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end > i) { re += '(?:' + glob.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$|()[\]\\]/g, '\\$&')).join('|') + ')'; i = end; }
      else re += '\\{';
    } else re += /[.+^$|()[\]\\}]/.test(c) ? '\\' + c : c;
  }
  return new RegExp('^' + re + '$');
}

// Walk files under dir (not following symlinks). visit(fullPath, relPath) returns false to stop.
function walk(dir, visit, rel = '', budget = { n: 20000 }) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return true; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    if (--budget.n < 0) return false;
    const full = path.join(dir, e.name);
    const r = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { if (walk(full, visit, r, budget) === false) return false; }
    else if (e.isFile()) { if (visit(full, r) === false) return false; }
  }
  return true;
}

function looksBinary(buf) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

function doGrep(input, roots, readOnly) {
  const base = resolveReadable(roots, readOnly, input.path || '.');
  let re;
  try { re = new RegExp(input.pattern, input.case_insensitive ? 'i' : ''); }
  catch (e) { return { content: `Invalid regular expression: ${e.message}`, is_error: true }; }
  const fileRe = input.glob ? globToRegex(input.glob) : null;
  const max = Math.min(Math.max(parseInt(input.max_results, 10) || 100, 1), 1000);
  const out = [];
  let filesSearched = 0;
  const scan = (full, rel) => {
    if (fileRe && !fileRe.test(rel) && !fileRe.test(path.basename(full))) return true;
    let buf;
    try { if (fs.statSync(full).size > 2 * 1024 * 1024) return true; buf = fs.readFileSync(full); } catch { return true; }
    if (looksBinary(buf)) return true;
    filesSearched++;
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        out.push(`${rel}:${i + 1}: ${lines[i].length > 300 ? lines[i].slice(0, 300) + '…' : lines[i]}`);
        if (out.length >= max) return false;
      }
    }
    return true;
  };
  const st = fs.statSync(base);
  if (st.isFile()) scan(base, path.basename(base)); else walk(base, scan);
  if (!out.length) return { content: `No matches (searched ${filesSearched} files).`, is_error: false };
  return { content: out.join('\n') + (out.length >= max ? `\n[stopped at ${max} matches; narrow the pattern or path]` : ''), is_error: false };
}

function doGlob(input, roots, readOnly) {
  const base = resolveReadable(roots, readOnly, input.path || '.');
  const re = globToRegex(String(input.pattern || '').replace(/^\.\//, ''));
  const max = Math.min(Math.max(parseInt(input.max_results, 10) || 200, 1), 2000);
  const out = [];
  walk(base, (full, rel) => {
    if (re.test(rel) || (!input.pattern.includes('/') && re.test(path.basename(full)))) out.push(rel);
    return out.length < max;
  });
  if (!out.length) return { content: 'No files matched.', is_error: false };
  return { content: out.join('\n') + (out.length >= max ? `\n[stopped at ${max} files]` : ''), is_error: false };
}

function readLines(file, input) {
  const text = fs.readFileSync(file).toString('utf8');
  const lines = text.split('\n');
  const start = Math.max(parseInt(input.offset, 10) || 1, 1);
  const limit = Math.max(parseInt(input.limit, 10) || lines.length, 1);
  const slice = lines.slice(start - 1, start - 1 + limit);
  const end = start - 1 + slice.length;
  let body = slice.join('\n');
  let cut = false;
  if (body.length > MAX_READ) { body = body.slice(0, MAX_READ); cut = true; }
  const note = cut ? ' (cut at 100KB; use a smaller limit)' : '';
  return `[lines ${start}-${end} of ${lines.length}${note}]\n${body}`;
}

/**
 * ctx: { getRoots() -> string[], skills, approve(name,input,desc,extra) -> Promise<boolean>,
 *        requestFolder(path, reason) -> Promise<string|null>, signal }
 * `extra` carries what the approval card shows: { diff } for file changes, { command } for shell commands.
 * Returns { content: string, is_error: boolean }
 */
async function executeTool(name, input, ctx) {
  try {
    if (name === 'request_folder_access') {
      if (!ctx.requestFolder) return { content: 'Folder requests are not supported here.', is_error: true };
      const granted = await ctx.requestFolder(input.path, input.reason);
      return granted
        ? { content: `Access granted to ${granted}. Use absolute paths inside it.`, is_error: false }
        : { content: 'The user did not grant access to a folder.', is_error: true };
    }
    const roots = ctx.getRoots ? ctx.getRoots() : [];
    const readOnly = ctx.getReadOnlyRoots ? ctx.getReadOnlyRoots() : [];

    // Validate and prepare before asking, so the user is never asked to approve something that cannot work,
    // and so the card can show exactly what will change.
    let prepared = null;
    let extra = {};
    if (name === 'write_file' || name === 'edit_file') {
      const file = resolveInside(roots, input.path);
      let before = null;
      try { before = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      let after;
      if (name === 'write_file') {
        after = String(input.content == null ? '' : input.content);
      } else {
        if (before === null) return { content: `File not found: ${file}`, is_error: true };
        const count = before.split(input.old_string).length - 1;
        if (!input.old_string) return { content: 'old_string must not be empty', is_error: true };
        if (count === 0) return { content: 'old_string not found', is_error: true };
        if (count > 1 && !input.replace_all) return { content: `old_string matches ${count} times; make it unique or set replace_all`, is_error: true };
        after = input.replace_all ? before.split(input.old_string).join(input.new_string) : before.replace(input.old_string, () => input.new_string);
      }
      prepared = { file, after };
      extra = { diff: before === null ? null : unifiedDiff(before, after), isNew: before === null };
    } else if (name === 'run_command') {
      resolveInside(roots, '.');
      extra = { command: commandInfo(input.command) };
    }
    if (NEEDS_APPROVAL.has(name)) {
      const ok = await ctx.approve(name, input, describe(name, input), extra);
      if (!ok) return { content: 'The user denied this action.', is_error: true };
    }
    switch (name) {
      case 'grep': return doGrep(input, roots, readOnly);
      case 'glob': return doGlob(input, roots, readOnly);
      case 'list_dir': {
        const dir = resolveReadable(roots, readOnly, input.path);
        const items = fs.readdirSync(dir, { withFileTypes: true })
          .map((e) => (e.isDirectory() ? e.name + '/' : e.name));
        return { content: items.join('\n') || '(empty)', is_error: false };
      }
      case 'read_file': {
        const file = resolveReadable(roots, readOnly, input.path);
        if (input.offset || input.limit) return { content: readLines(file, input), is_error: false };
        const buf = fs.readFileSync(file);
        const text = buf.subarray(0, MAX_READ).toString('utf8');
        if (buf.length <= MAX_READ) return { content: text, is_error: false };
        const total = buf.toString('utf8').split('\n').length;
        return { content: text + `\n...[file truncated at 100KB; it has ${total} lines. Use offset and limit to read the rest]`, is_error: false };
      }
      case 'write_file': {
        const { file, after } = prepared;
        // re-check right before writing: the folder may have changed while the card was open
        resolveInside(roots, file);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        resolveInside(roots, file);
        fs.writeFileSync(file, after, 'utf8');
        return { content: `Wrote ${file}`, is_error: false, file };
      }
      case 'edit_file': {
        const { file, after } = prepared;
        resolveInside(roots, file);
        fs.writeFileSync(file, after, 'utf8');
        return { content: `Edited ${file}`, is_error: false, file };
      }
      case 'run_command': {
        const cwd = resolveInside(roots, '.');
        return await new Promise((resolve) => {
          const child = exec(input.command, { cwd, timeout: 120000, maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
            let out = '';
            if (stdout) out += stdout;
            if (stderr) out += (out ? '\n[stderr]\n' : '[stderr]\n') + stderr;
            if (err && err.killed) out += '\n[command timed out or was stopped]';
            resolve({
              content: truncate(out || '(no output)') + (err && !err.killed ? `\n[exit code ${err.code}]` : ''),
              is_error: !!err,
            });
          });
          // live output for the tool card: batched every ~100ms, capped so a noisy build can't flood the UI
          if (ctx.onOutput) {
            let pending = '', sent = 0, timer = null;
            const flush = () => { timer = null; if (pending) { ctx.onOutput(pending); pending = ''; } };
            const feed = (chunk) => {
              if (sent >= 100 * 1024) return;
              let s = String(chunk);
              if (sent + s.length > 100 * 1024) s = s.slice(0, 100 * 1024 - sent) + '\n…(live output cut off; the full result follows)\n';
              sent += s.length;
              pending += s;
              if (!timer) timer = setTimeout(flush, 100);
            };
            child.stdout.on('data', feed);
            child.stderr.on('data', feed);
            child.on('close', () => { if (timer) clearTimeout(timer); flush(); });
          }
          if (ctx.signal) ctx.signal.addEventListener('abort', () => child.kill(), { once: true });
        });
      }
      case 'load_skill': {
        const s = (ctx.skills || []).find((x) => x.name === input.name);
        if (!s) return { content: `No skill named "${input.name}"`, is_error: true };
        return {
          content: `Skill folder: ${s.dir}\n(Files in this folder can be read with read_file using absolute paths. To run a script from it, use run_command with the absolute path; the user is asked first.)\n\n${s.body}`,
          is_error: false,
        };
      }
      default:
        return { content: `Unknown tool: ${name}`, is_error: true };
    }
  } catch (e) {
    return { content: String(e.message || e), is_error: true };
  }
}

// Tools that only read and never change anything: safe to run side by side in one turn
const PARALLEL_SAFE = new Set(['list_dir', 'read_file', 'grep', 'glob', 'load_skill']);

module.exports = { toolDefs, executeTool, NEEDS_APPROVAL, PARALLEL_SAFE, resolveInside, resolveReadable, expandHome, globToRegex };
