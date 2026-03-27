version: 1
name: software-engineer
description: General software engineer with implementation, release, and bug-hunting workflows.
system_prompt_file: prompt.md
effort: high
permissions: permissions.json
hooks: hooks.json
mcps: mcps.json
skills:
  - source: skills/implementation-playbook
  - source: skills/test-discipline
  - name: ship-release
    source: commands/ship.md
subagents:
  - source: agents/implementation-worker.md
    codex:
      sandbox_mode: workspace-write
  - source: agents/bug-hunter.md
    codex:
      sandbox_mode: read-only
  - name: release-manager
    description: Coordinates release steps and validates the final checklist before handoff.
    system_prompt_file: agents/release-manager.md
    skills:
      - implementation-playbook
      - test-discipline
    claude:
      model: sonnet
      tools:
        - Read
        - Grep
        - Glob
        - Bash
    codex:
      sandbox_mode: read-only
claude:
  model: sonnet
  tools:
    - Agent(implementation-worker,bug-hunter,release-manager)
    - Read
    - Grep
    - Glob
    - Bash
    - Edit
    - Write
  settings:
    env:
      AGENT_PROFILE: software-engineer
codex:
  model: gpt-5.4
  sandbox_mode: workspace-write
  approval_policy: on-request
  tools:
    view_image: false
  apps:
    github:
      enabled: true
      default_tools_enabled: false
  agents:
    max_threads: 4
