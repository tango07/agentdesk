// Approval policy for shell commands. "Always allow this run" must not turn into a blank cheque:
// it only covers simple commands of the same program, and never anything that looks destructive.

const DANGEROUS = [
  [/\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+/, 'deletes files recursively or forcibly'],
  [/\bsudo\b/, 'runs with administrator rights'],
  [/\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da)?sh\b/, 'pipes a download into a shell'],
  [/\bmkfs|\bdd\s+if=|\bdiskutil\s+(erase|partition)/, 'can wipe a disk'],
  [/\bchmod\s+(-R|--recursive)\b|\bchown\s+(-R|--recursive)\b/, 'changes permissions recursively'],
  [/\bgit\s+(push\s+.*--force|push\s+-f|reset\s+--hard|clean\s+-[a-z]*f)/, 'rewrites or discards git history/work'],
  [/>\s*\/(etc|usr|bin|sbin|System|Library)\//, 'writes to a system folder'],
  [/\b(shutdown|reboot|halt)\b/, 'shuts the computer down'],
  [/:\s*\(\)\s*\{.*\};\s*:/, 'fork bomb'],
  [/\b(launchctl|crontab)\b/, 'changes background jobs'],
];

// Anything that chains, redirects, substitutes or backgrounds is not "simple"
const COMPLEX = /[;&|<>`$(){}\n\\]/;

function commandInfo(command) {
  const cmd = String(command || '').trim();
  const hit = DANGEROUS.find(([re]) => re.test(cmd));
  const simple = !!cmd && !COMPLEX.test(cmd);
  const program = simple ? cmd.split(/\s+/)[0] : '';
  return { simple, program, dangerous: !!hit, reason: hit ? hit[1] : '' };
}

/** Key remembered when the user picks "Always allow this run". null = can't be remembered. */
function rememberKey(name, input) {
  if (name !== 'run_command') return name;
  const info = commandInfo(input && input.command);
  return info.simple && !info.dangerous ? `run_command:${info.program}` : null;
}

/** True if a previous "always allow" decision still covers this call. */
function isPreApproved(name, input, allowed) {
  const key = rememberKey(name, input);
  return key !== null && allowed.has(key);
}

module.exports = { commandInfo, rememberKey, isPreApproved };
