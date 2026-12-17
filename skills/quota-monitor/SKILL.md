---
name: quota-monitor
description: >-
  Open the live Antigravity quota monitor dashboard or check current remaining
  model quotas, reset countdowns, and recent usage trends via the quota-monitor
  MCP App.
---

# Quota Monitor

Use the `open_quota_dashboard` tool from the `quota-monitor` MCP server whenever
the user asks to check their Antigravity quota, remaining model limits, reset
countdowns, or open the quota monitor panel.

## Guidelines

1. Call `open_quota_dashboard` with `{}` (or `force: true` if the user asks for
   an immediate fresh check).
2. The tool renders an interactive dashboard in the Antigravity side pane
   (`aux_pane`) and sidebar (`global`) that polls `agy usage --json` silently
   without consuming model tokens.
3. Summarize the key remaining percentages and nearest reset times concisely in
   your text reply based on the tool output. If `agy` CLI is not installed or
   not signed in yet, surface the exact setup instructions returned by the tool.
