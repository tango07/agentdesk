---
name: code-review
description: Review code in the workspace for bugs, security issues and readability. Use when the user asks for a review or "what's wrong with this code".
---

# Code review

1. Use `list_dir` and `read_file` to read the relevant files. Don't guess at contents.
2. Look for, in this order: correctness bugs, security problems (injection, secrets, unsafe input), error handling gaps, then readability.
3. Report findings as a short list, most severe first. For each: file and line or function, what is wrong, and a concrete fix.
4. Only edit files if the user asks you to apply the fixes.
