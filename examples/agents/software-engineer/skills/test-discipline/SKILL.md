---
name: test-discipline
description: Use when writing code or reviewing a fix so validation covers behavior, failure paths, and regressions.
---

# Test Discipline

Treat verification as part of the task, not a separate afterthought.

## Checklist

1. Identify the exact behavior that changed.
2. Run the narrowest meaningful validation first.
3. Cover failure paths if the change touches parsing, IO, state, or permissions.
4. State clearly if tests could not be run and why.
