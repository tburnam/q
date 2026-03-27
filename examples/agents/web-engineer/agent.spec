version: 1
name: web-engineer
description: Frontend-focused engineer for UI implementation, browser debugging, and design polish.
system_prompt_file: prompt.md
effort: high
permissions: permissions.json
hooks: hooks.json
mcps: mcps.json
skills:
  - source: skills/frontend-standards
  - source: skills/accessibility-qa
  - name: run-ui-audit
    source: commands/ui-audit.md
subagents:
  - source: agents/ui-builder.md
    codex:
      sandbox_mode: workspace-write
  - source: agents/browser-debugger.md
    codex:
      sandbox_mode: read-only
  - name: design-reviewer
    description: Reviews visual hierarchy, spacing, responsiveness, and interaction polish.
    system_prompt_file: agents/design-reviewer.md
    skills:
      - frontend-standards
      - accessibility-qa
    claude:
      model: sonnet
      tools:
        - Read
        - Grep
        - Glob
    codex:
      sandbox_mode: read-only
claude:
  model: sonnet
  tools:
    - Agent(ui-builder,browser-debugger,design-reviewer)
    - Read
    - Grep
    - Glob
    - Bash
    - Edit
    - Write
codex:
  model: gpt-5.4
  approval_policy: on-request
  sandbox_mode: workspace-write
  web_search: live
  tools:
    view_image: true
  agents:
    max_threads: 3
