version: 1
name: pr-reviewer
description: Comprehensive PR reviewer that coordinates specialized analyzers.
system_prompt_file: prompt.md
effort: high
permissions: permissions.json
skills:
  - name: review-pr
    source: commands/review-pr.md
subagents:
  - source: agents/comment-analyzer.md
    codex:
      sandbox_mode: read-only
  - source: agents/pr-test-analyzer.md
    codex:
      sandbox_mode: read-only
  - source: agents/silent-failure-hunter.md
    codex:
      sandbox_mode: read-only
  - source: agents/type-design-analyzer.md
    codex:
      sandbox_mode: read-only
  - source: agents/code-reviewer.md
    codex:
      sandbox_mode: read-only
  - source: agents/code-simplifier.md
    codex:
      sandbox_mode: read-only
claude:
  model: sonnet
  tools:
    - Agent
    - Read
    - Grep
    - Glob
    - Bash
codex:
  model: gpt-5.4
  agents:
    max_threads: 6
