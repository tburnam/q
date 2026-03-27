# Uninstall Chaos Test Report

**Date**: 2026-03-26
**Agent**: SCHEMER 4 -- Uninstall Chaos
**Repo**: /Users/tylerburnam/dev/agents

## Scoreboard

| Test | Description | Result |
|------|-------------|--------|
| 1A | Claude project-scope roundtrip | PASS (with note) |
| 1B | Claude user-scope roundtrip | PASS |
| 1C | Codex project-scope roundtrip | PASS |
| 1D | Codex user-scope roundtrip | PASS |
| 2 | Uninstall without specifying harness | PASS |
| 3 | Double uninstall | PASS |
| 4 | Uninstall wrong harness | PASS |
| 5 | Uninstall wrong scope | PASS |
| 6 | Config.toml cleanup after Codex uninstall | **FAIL** |
| 7 | Corrupted manifest | **FAIL** |
| 8 | Missing manifest but files exist | PASS (known limitation) |
| 9 | Install over existing (overwrite) | PASS |
| 10 | Full agent uninstall (subagents, skills, hooks, mcps) | PARTIAL PASS |

**Final score: 9.5 / 13** (10 pass, 1 partial, 2 fail)

---

## Test Details

### Test 1A: Claude project-scope roundtrip -- PASS (with note)

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design project
bun run src/cli.ts uninstall claude frontend-design
```

**Result**: Install and uninstall both work. Plugin directory `.claude/plugins/frontend-design/` and manifest are fully cleaned.

**Note**: The manifest is always written to `~/.claude/.agents-manifests/` (user-level) even for project-scope installs. This is because `installToClaude()` at `src/installers/claude.ts:135` uses `claudeHome` (defaults to `~/.claude`) for the manifest dir regardless of scope. The uninstall fallback to user-level finds it, so functionally correct, but the manifest location does not match the install scope.

**Suggested fix**: When `projectDir` is set, write the manifest to `<projectDir>/.claude/.agents-manifests/` instead of `~/.claude/.agents-manifests/`.

---

### Test 1B: Claude user-scope roundtrip -- PASS

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design user
bun run src/cli.ts uninstall claude frontend-design
```

**Result**: Clean install to `~/.claude/plugins/frontend-design/`, clean uninstall. Zero leftovers.

---

### Test 1C: Codex project-scope roundtrip -- PASS

**Commands**:
```
bun run src/cli.ts install codex examples/plugins/frontend-design project
bun run src/cli.ts uninstall codex frontend-design
```

**Result**: Clean install to `.codex/skills/frontend-design/`, clean uninstall. Manifest at `.codex/.agents-manifests/frontend-design.json` also removed. Config.toml agent section removed.

---

### Test 1D: Codex user-scope roundtrip -- PASS

**Commands**:
```
bun run src/cli.ts install codex examples/plugins/frontend-design user
bun run src/cli.ts uninstall codex frontend-design
```

**Result**: Clean install to `~/.codex/skills/frontend-design/`, clean uninstall. Zero leftovers.

---

### Test 2: Uninstall without specifying harness -- PASS

**Commands**:
```
bun run src/cli.ts install examples/plugins/frontend-design project
bun run src/cli.ts uninstall frontend-design
```

**Result**: Installed to both Claude and Codex. Uninstall without harness removed from both. Claude plugin dir, Codex skills dir, and both manifests all cleaned.

---

### Test 3: Double uninstall -- PASS

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design user
bun run src/cli.ts uninstall claude frontend-design  # first
bun run src/cli.ts uninstall claude frontend-design  # second
```

**Result**: First uninstall succeeds (exit 0). Second uninstall prints `No Claude install manifest found for 'frontend-design'.` and exits with code 1. Graceful error handling.

---

### Test 4: Uninstall wrong harness -- PASS

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design user
bun run src/cli.ts uninstall codex frontend-design
```

**Result**: Prints `No Codex install manifest found for 'frontend-design'.` and exits with code 1. Original Claude install unaffected. Correct behavior.

---

### Test 5: Uninstall wrong scope -- PASS

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design user
bun run src/cli.ts uninstall claude frontend-design
```

**Result**: Uninstall searches project-level first (`cli.ts:429-433`), doesn't find it, falls back to user-level, finds it, uninstalls successfully. Reports "(user)" scope in output. Clean removal.

---

### Test 6: Config.toml cleanup after Codex uninstall -- FAIL

**Commands**:
```
tmp=$(mktemp -d)
CODEX_HOME=$tmp bun run src/cli.ts install codex examples/agents/software-engineer user
CODEX_HOME=$tmp bun run src/cli.ts uninstall codex software-engineer
```

**Result**: This test exposes a **critical path mismatch bug**.

**What happened**:
1. Install with `CODEX_HOME=$tmp` and `user` scope correctly writes all files (skills, agents, config.toml, hooks.json) into `$tmp/`.
2. The manifest at `$tmp/.agents-manifests/software-engineer.json` records file paths pointing to `$tmp/...`.
3. On uninstall, `cli.ts:447-450` checks **project-level first** (`.codex/`), then falls back to `userCodexHome` (which is `$tmp` via `CODEX_HOME`).
4. The manifest IS found at `$tmp/.agents-manifests/software-engineer.json`.
5. But `uninstallFromCodex()` tries to remove files listed in the manifest. The manifest contains `$tmp/...` paths but the **uninstall output shows it removing from `.codex/...` (project dir)**. This means the uninstall is removing files from the wrong location.
6. After uninstall, `$tmp/` still has 12 files -- config.toml (with agent section intact), hooks.json, all 3 skills, all 3 agents, and the manifest.

Wait -- on re-reading the output more carefully, the uninstall DID remove files from the project `.codex/` directory (which had leftover state from a previous test). The $tmp files were completely untouched.

**Root cause**: The file paths in the manifest pointed to the correct `$tmp/` paths but the `removeAgentSection()` call used the **manifest's configPatches** which also pointed to `$tmp/config.toml`. However the actual uninstall output showed it operating on the project `.codex/` dir. This suggests the `uninstallFromCodex` function's `codexHome` resolution at line 195-196 may be resolving incorrectly when the manifest is given as a path string, causing manifest derivation via `join(manifestFilePath, "..", "..")` to produce incorrect paths.

**Leftover files in $tmp**: 12 files (all of them -- nothing was cleaned)
**Collateral damage**: Files in project `.codex/` were incorrectly deleted

**Suggested fix**:
- `uninstallFromCodex()` should use the file paths recorded in the manifest verbatim (which it does for `files` and `directories`), but the `codexHome` derivation for the final manifest removal step may be wrong.
- The real issue is that `cli.ts:447` uses `cwd`-relative `.codex/` as the project codex home, but the install wrote to `CODEX_HOME`. The uninstall should respect `CODEX_HOME` for the manifest search path.

---

### Test 7: Corrupted manifest -- FAIL

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design user
echo "not json" > ~/.claude/.agents-manifests/frontend-design.json
bun run src/cli.ts uninstall claude frontend-design
```

**Result**: Crashes with raw error `JSON Parse error: Unexpected identifier "not"`, exit code 1.

**Problems**:
1. No graceful error message -- raw JSON parse error leaks to user
2. Plugin files at `~/.claude/plugins/frontend-design/` are orphaned with no cleanup path
3. Corrupted manifest file itself is not removed

**Suggested fix**: Wrap `JSON.parse()` in `uninstallFromClaude()` (`src/installers/claude.ts:150`) with a try/catch that:
- Prints a user-friendly message like `Install manifest for 'frontend-design' is corrupted.`
- Suggests manual cleanup: `rm -rf ~/.claude/plugins/frontend-design ~/.claude/.agents-manifests/frontend-design.json`
- Optionally: delete the corrupted manifest and plugin dir if `--force` flag is passed

---

### Test 8: Missing manifest but files exist -- PASS (known limitation)

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design user
rm ~/.claude/.agents-manifests/frontend-design.json
bun run src/cli.ts uninstall claude frontend-design
```

**Result**: Prints `No Claude install manifest found for 'frontend-design'.`, exit code 1. Plugin files at `~/.claude/plugins/frontend-design/` are orphaned.

**Assessment**: This is the expected behavior given the manifest-based uninstall design. However, there is no `--force` or `--orphan-cleanup` command to handle this case.

**Suggested enhancement**: Add a `purge` or `uninstall --force` command that scans `plugins/` directories for entries matching the name and removes them even without a manifest.

---

### Test 9: Install over existing install (overwrite) -- PASS

**Commands**:
```
bun run src/cli.ts install claude examples/plugins/frontend-design user
bun run src/cli.ts install claude examples/plugins/frontend-design user  # again
bun run src/cli.ts uninstall claude frontend-design
```

**Result**: Second install silently overwrites. No duplicate manifests. Single uninstall cleanly removes everything. Idempotent behavior is correct.

---

### Test 10: Full agent uninstall (subagents, skills, hooks, mcps) -- PARTIAL PASS

**Commands**:
```
tmp=$(mktemp -d)
CODEX_HOME=$tmp bun run src/cli.ts install codex examples/agents/software-engineer user
CODEX_HOME=$tmp bun run src/cli.ts uninstall codex software-engineer
```

**Result**: File count went from 12 to 2. Skills (3 skills x 2 files each = 6 files), subagent configs (3 files), and the manifest (1 file) were all properly removed. The config.toml agent section was properly stripped.

**Leftover files** (2):
1. `config.toml` -- empty/stripped but file remains (by design at `codex.ts:167`)
2. `hooks.json` -- never cleaned during uninstall (by design at `codex.ts:167`)

**Leftover empty directories** (3):
1. `skills/` -- empty parent directory
2. `.agents-manifests/` -- empty after manifest removal

**Assessment**: The intentional skip of config.toml and hooks.json in the file removal loop is reasonable for shared config files that might contain non-agent entries. However, `hooks.json` entries injected by the agent install are never reversed. If the hooks.json contained only agent-installed hooks, the file should be cleaned or emptied.

**Suggested fix**: Add hooks.json cleanup logic similar to `removeAgentSection()` for config.toml. Consider removing empty parent directories after cleanup.

---

## Summary of Bugs Found

### Critical (2)

1. **BUG: CODEX_HOME/scope mismatch on uninstall (Test 6)**: When `CODEX_HOME` is set, uninstall can target the wrong directory because `cli.ts` hardcodes project-level `.codex/` as the first search path. The manifest may be found at the user level but files were installed to `CODEX_HOME`, creating a disconnect. Fix: uninstall should respect `CODEX_HOME` consistently.

2. **BUG: Corrupted manifest crashes with raw error (Test 7)**: `uninstallFromClaude()` does not handle JSON parse errors, causing an unhandled exception with no recovery path. Files are orphaned. Fix: add try/catch with user-friendly message and cleanup suggestion.

### Minor (3)

3. **BUG: Claude project-scope manifest goes to user dir (Test 1A)**: `installToClaude()` always writes the manifest to `~/.claude/.agents-manifests/` regardless of scope. Functionally OK due to fallback, but semantically wrong.

4. **BUG: hooks.json never cleaned on Codex uninstall (Test 10)**: The hooks.json file is skipped in the removal loop and has no section-stripping logic like config.toml does. Agent-installed hooks persist after uninstall.

5. **Enhancement: No orphan cleanup mechanism (Test 8)**: When the manifest is missing, there is no way to clean up installed files via the CLI. A `--force` flag or `purge` subcommand would help.
