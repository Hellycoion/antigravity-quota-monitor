import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const IS_WIN = process.platform === "win32";

/**
 * Candidate locations where `agy` CLI may be installed on Windows / macOS / Linux,
 * even if the parent MCP host process hasn't refreshed its PATH yet.
 */
function getCandidateAgyPaths(customPath) {
  const candidates = [];
  const add = (p) => {
    if (p && typeof p === "string") {
      const trimmed = p.trim().replace(/^"(.*)"$/, "$1");
      if (trimmed && !candidates.includes(trimmed)) {
        candidates.push(trimmed);
      }
    }
  };

  add(customPath);
  add(process.env.AGY_BIN_PATH);

  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const userProfile = process.env.USERPROFILE || home;

  if (IS_WIN) {
    const dirs = [
      path.join(localAppData, "Programs", "antigravity-cli"),
      path.join(localAppData, "Programs", "antigravity", "bin"),
      path.join(localAppData, "Programs", "Antigravity", "bin"),
      path.join(localAppData, "antigravity-cli", "bin"),
      path.join(localAppData, "antigravity-cli"),
      path.join(localAppData, "antigravity", "bin"),
      path.join(localAppData, "agy", "bin"),
      path.join(userProfile, ".antigravity", "bin"),
      path.join(userProfile, ".antigravity-cli", "bin"),
      path.join(userProfile, ".agy", "bin"),
      path.join(userProfile, ".local", "bin"),
      path.join(userProfile, "bin"),
      path.join(appData, "npm"),
    ];
    const names = ["agy.exe", "agy.cmd", "agy.bat"];
    for (const dir of dirs) {
      for (const name of names) {
        add(path.join(dir, name));
      }
    }

    // Also scan current PATH entries explicitly
    const pathEntries = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
    for (const dir of pathEntries) {
      for (const name of names) {
        add(path.join(dir, name));
      }
    }
  } else {
    const dirs = [
      path.join(home, ".local", "bin"),
      path.join(home, ".antigravity", "bin"),
      path.join(home, ".agy", "bin"),
      "/usr/local/bin",
      "/opt/homebrew/bin",
      ...(process.env.PATH || "").split(path.delimiter).filter(Boolean),
    ];
    for (const dir of dirs) {
      add(path.join(dir, "agy"));
    }
  }

  return candidates;
}

/**
 * Locate the `agy` executable on disk.
 */
export function findAgyBinary(customPath = "") {
  const candidates = getCandidateAgyPaths(customPath);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore permission or stat errors on individual directories
    }
  }
  return null;
}

/**
 * Normalize an ISO timestamp. Epoch 0 (1970-01-01...) indicates an unspent full bucket.
 */
export function normalizeResetTime(raw) {
  if (raw === null || raw === undefined || raw === "") {
    return { resetTime: null, resetEpochMs: null, isUnstarted: false };
  }

  if (typeof raw === "number" && Number.isFinite(raw)) {
    const ms = raw < 1e12 ? raw * 1000 : raw;
    if (ms <= 86_400_000) {
      return { resetTime: null, resetEpochMs: null, isUnstarted: true };
    }
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) {
      return { resetTime: d.toISOString(), resetEpochMs: d.getTime(), isUnstarted: false };
    }
    return { resetTime: null, resetEpochMs: null, isUnstarted: false };
  }

  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s || s.startsWith("1970-01-01") || s.startsWith("0001-01-01")) {
      return { resetTime: null, resetEpochMs: null, isUnstarted: true };
    }
    const parsed = Date.parse(s);
    if (!Number.isNaN(parsed)) {
      if (parsed <= 86_400_000) {
        return { resetTime: null, resetEpochMs: null, isUnstarted: true };
      }
      return { resetTime: new Date(parsed).toISOString(), resetEpochMs: parsed, isUnstarted: false };
    }
  }

  return { resetTime: null, resetEpochMs: null, isUnstarted: false };
}

function clampPct(val) {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  return Math.round(Math.max(0, Math.min(100, val)) * 10) / 10;
}

function extractRemainingPct(bucket) {
  const frac =
    bucket.remaining_fraction ??
    bucket.remainingFraction ??
    bucket.remaining_ratio ??
    bucket.remainingRatio;
  if (typeof frac === "number" && Number.isFinite(frac)) {
    return clampPct(frac <= 1.0001 ? frac * 100 : frac);
  }

  const pct =
    bucket.remaining_percent ??
    bucket.remainingPercent ??
    bucket.remaining_percentage ??
    bucket.remainingPercentage;
  if (typeof pct === "number" && Number.isFinite(pct)) {
    return clampPct(pct);
  }

  const usedFrac = bucket.used_fraction ?? bucket.usedFraction;
  if (typeof usedFrac === "number" && Number.isFinite(usedFrac)) {
    const usedPct = usedFrac <= 1.0001 ? usedFrac * 100 : usedFrac;
    return clampPct(100 - usedPct);
  }

  const usedPct = bucket.used_percent ?? bucket.usedPercent;
  if (typeof usedPct === "number" && Number.isFinite(usedPct)) {
    return clampPct(100 - usedPct);
  }

  if (
    typeof bucket.remaining === "number" &&
    typeof bucket.limit === "number" &&
    bucket.limit > 0
  ) {
    return clampPct((bucket.remaining / bucket.limit) * 100);
  }

  return null;
}

function humanizeBucketLabel(bucket, idx) {
  const candidates = [bucket.window, bucket.id, bucket.name, bucket.label].filter(Boolean).map(String);
  const combined = candidates.join(" ").toLowerCase();
  if (
    combined.includes("5h") ||
    combined.includes("5 hour") ||
    combined.includes("5-hour") ||
    combined.includes("five hour") ||
    combined.includes("five-hour")
  ) {
    return "5 小时滚动额度";
  }
  if (combined.includes("weekly") || combined.includes("7d") || combined.includes("week") || combined.includes("7 day")) {
    return "周额度";
  }
  if (combined.includes("daily") || combined.includes("24h") || combined.includes("day")) {
    return "日额度";
  }
  return candidates[0] || `窗口 ${idx + 1}`;
}

function normalizeBucket(bucket, idx) {
  const remainingPct = extractRemainingPct(bucket);
  const usedPct = remainingPct !== null ? Math.round((100 - remainingPct) * 10) / 10 : null;
  const resetRaw =
    bucket.reset_time ??
    bucket.resetTime ??
    bucket.resets_at ??
    bucket.resetsAt ??
    bucket.reset_at ??
    bucket.resetAt;
  const { resetTime, resetEpochMs, isUnstarted } = normalizeResetTime(resetRaw);

  const id = String(bucket.id || bucket.window || bucket.name || `bucket_${idx}`);
  const name = humanizeBucketLabel(bucket, idx);
  const windowLabel = String(bucket.window || bucket.name || bucket.id || "");

  return {
    id,
    name,
    window: windowLabel,
    remainingPct,
    usedPct,
    resetTime,
    resetEpochMs,
    isUnstarted: isUnstarted || (remainingPct === 100 && !resetTime),
  };
}

function extractModelsFromDescription(desc) {
  if (typeof desc !== "string") return [];
  const match = desc.match(/models?\s+within\s+this\s+group\s*:\s*(.+)$/i);
  if (!match) return [];
  return match[1]
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function bucketSortOrder(bucket) {
  const key = `${bucket.window} ${bucket.id} ${bucket.name}`.toLowerCase();
  if (key.includes("5h") || key.includes("5 小时") || key.includes("five hour")) return 0;
  if (key.includes("day") || key.includes("24h") || key.includes("日")) return 1;
  if (key.includes("week") || key.includes("7d") || key.includes("周")) return 2;
  return 3;
}

function normalizeGroup(group, idx) {
  const rawBuckets = Array.isArray(group.buckets)
    ? group.buckets
    : Array.isArray(group.windows)
      ? group.windows
      : Array.isArray(group.limits)
        ? group.limits
        : [];

  const buckets = rawBuckets.map((b, bIdx) => normalizeBucket(b, bIdx));
  const title = String(
    group.name || group.title || group.label || group.description || group.id || `模型分组 ${idx + 1}`
  );
  const id = String(group.id || title.toLowerCase().replace(/[^a-z0-9]+/g, "_") || `group_${idx}`);

  const models = Array.isArray(group.models) && group.models.length > 0
    ? group.models.map(String)
    : extractModelsFromDescription(group.description);

  // If the group itself has remaining_fraction directly without nested buckets
  if (buckets.length === 0 && extractRemainingPct(group) !== null) {
    buckets.push(normalizeBucket(group, 0));
  }

  buckets.sort((a, b) => bucketSortOrder(a) - bucketSortOrder(b));

  return {
    id,
    description: title,
    models,
    buckets,
  };
}

/**
 * Extract JSON payload from stdout (handles single JSON doc, NDJSON stream, or leading log lines).
 */
function extractJsonPayloads(rawText) {
  const trimmed = (rawText || "").trim();
  if (!trimmed) return [];

  // 1. Direct JSON parse
  try {
    return [JSON.parse(trimmed)];
  } catch {
    // fall through
  }

  // 2. NDJSON lines
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const parsedLines = [];
  for (const line of lines) {
    if (line.startsWith("{") || line.startsWith("[")) {
      try {
        parsedLines.push(JSON.parse(line));
      } catch {
        // ignore non-JSON line
      }
    }
  }
  if (parsedLines.length > 0) return parsedLines;

  // 3. Extract outermost JSON object
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return [JSON.parse(trimmed.slice(firstBrace, lastBrace + 1))];
    } catch {
      // ignore
    }
  }

  return [];
}

function findDataRoot(payloads) {
  for (const p of payloads) {
    if (!p || typeof p !== "object") continue;
    if (p.command?.data && typeof p.command.data === "object") return { root: p.command.data, envelope: p };
    if (p.command_result?.data && typeof p.command_result.data === "object") return { root: p.command_result.data, envelope: p };
    if (p.result?.command?.data && typeof p.result.command.data === "object") return { root: p.result.command.data, envelope: p };
    if (p.data && typeof p.data === "object" && (Array.isArray(p.data.groups) || Array.isArray(p.data.model_groups))) {
      return { root: p.data, envelope: p };
    }
    if (Array.isArray(p.groups) || Array.isArray(p.model_groups) || Array.isArray(p.quotas)) {
      return { root: p, envelope: p };
    }
  }
  return payloads.length > 0 ? { root: payloads[payloads.length - 1], envelope: payloads[payloads.length - 1] } : null;
}

/**
 * Fallback parser if `agy usage` outputs plain text rows instead of JSON.
 */
function parsePlainTextFallback(rawText) {
  const groups = [];
  const lines = (rawText || "").split(/\r?\n/);
  let currentGroup = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pctMatch) {
      const pct = clampPct(Number(pctMatch[1]));
      const isUsed = /used|已用/i.test(line) && !/remaining|left|剩余/i.test(line);
      const remainingPct = isUsed ? clampPct(100 - pct) : pct;
      const windowLabel = /week|7d|周/i.test(line)
        ? "周额度"
        : /5h|5\s*h|5\s*hour|5小时/i.test(line)
          ? "5 小时滚动额度"
          : line.split(/[:|\t]/)[0].trim().slice(0, 32) || "当前窗口";

      if (!currentGroup) {
        currentGroup = { id: "default", description: "Antigravity 模型额度", models: [], buckets: [] };
        groups.push(currentGroup);
      }

      currentGroup.buckets.push({
        id: `${currentGroup.id}_${currentGroup.buckets.length}`,
        name: windowLabel,
        window: windowLabel,
        remainingPct,
        usedPct: remainingPct !== null ? Math.round((100 - remainingPct) * 10) / 10 : null,
        resetTime: null,
        resetEpochMs: null,
        isUnstarted: remainingPct === 100,
      });
    } else if (/gemini|claude|gpt|model|pro|flash|neon|carbon|hydrogen/i.test(line) && line.length < 64) {
      currentGroup = {
        id: line.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
        description: line.replace(/[:\-]+$/, "").trim(),
        models: [],
        buckets: [],
      };
      groups.push(currentGroup);
    }
  }

  return groups.filter((g) => g.buckets.length > 0);
}

/**
 * Parse raw stdout from `agy usage --json` into a normalized quota snapshot.
 */
export function parseAgyUsageOutput(rawText, nowMs = Date.now()) {
  const payloads = extractJsonPayloads(rawText);
  const found = findDataRoot(payloads);

  if (found && found.root && typeof found.root === "object") {
    const data = found.root;
    const rawGroups =
      data.groups ??
      data.model_groups ??
      data.modelGroups ??
      data.quotas ??
      data.tiers ??
      [];

    const groups = Array.isArray(rawGroups)
      ? rawGroups.map((g, i) => normalizeGroup(g, i)).filter((g) => g.buckets.length > 0)
      : [];

    const planName =
      data.plan_name ??
      data.planName ??
      data.plan ??
      data.tier ??
      data.subscription ??
      found.envelope?.plan ??
      null;

    const accountEmail =
      data.email ??
      data.account ??
      data.user ??
      found.envelope?.account ??
      null;

    const credits =
      data.credits ??
      data.ai_credits ??
      data.aiCredits ??
      null;

    const summaryMessage =
      data.summary ??
      data.message ??
      data.notice ??
      found.envelope?.message ??
      null;

    return {
      ok: true,
      parsedFrom: groups.length > 0 ? "json" : "json_no_buckets",
      fetchedAt: new Date(nowMs).toISOString(),
      fetchedEpochMs: nowMs,
      planName: planName ? String(planName) : null,
      accountEmail: accountEmail ? String(accountEmail) : null,
      credits,
      summaryMessage: summaryMessage ? String(summaryMessage) : null,
      groups,
      raw: found.envelope,
    };
  }

  const textGroups = parsePlainTextFallback(rawText);
  if (textGroups.length > 0) {
    return {
      ok: true,
      parsedFrom: "text_fallback",
      fetchedAt: new Date(nowMs).toISOString(),
      fetchedEpochMs: nowMs,
      planName: null,
      accountEmail: null,
      credits: null,
      summaryMessage: null,
      groups: textGroups,
      raw: rawText,
    };
  }

  return {
    ok: false,
    errorCode: "PARSE_FAILED",
    errorMessage: "无法解析 agy usage 输出内容",
    fetchedAt: new Date(nowMs).toISOString(),
    fetchedEpochMs: nowMs,
    groups: [],
    raw: rawText,
  };
}

function findRunHiddenHelper() {
  if (!IS_WIN) return null;
  const bases = [];
  if (typeof __dirname === "string") {
    bases.push(__dirname, path.join(__dirname, "..", "dist"));
  }
  if (process.argv[1]) {
    const entryDir = path.dirname(path.resolve(process.argv[1]));
    bases.push(entryDir, path.join(entryDir, "..", "dist"));
  }
  bases.push(path.resolve(process.cwd(), "dist"));

  for (const dir of bases) {
    const candidate = path.join(dir, "run-hidden.exe");
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // continue
    }
  }
  return null;
}

async function runAgyCommand(binaryPath, args, timeoutMs = 20_000) {
  const isBatchScript = IS_WIN && /\.(cmd|bat)$/i.test(binaryPath);
  const rawCmd = isBatchScript ? process.env.ComSpec || "cmd.exe" : binaryPath;
  const rawArgs = isBatchScript ? ["/d", "/s", "/c", binaryPath, ...args] : args;

  const hiddenHelper = findRunHiddenHelper();
  const execCmd = hiddenHelper || rawCmd;
  const execArgs = hiddenHelper ? [rawCmd, ...rawArgs] : rawArgs;

  const { stdout, stderr } = await execFileAsync(execCmd, execArgs, {
    timeout: timeoutMs,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
    env: {
      ...process.env,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    },
  });

  return { stdout: stdout || "", stderr: stderr || "" };
}

function classifyCliError(stderr, stdout, err) {
  const combined = `${stderr || ""}\n${stdout || ""}\n${err?.message || ""}`.toLowerCase();

  if (
    combined.includes("not logged in") ||
    combined.includes("sign in") ||
    combined.includes("authenticate") ||
    combined.includes("unauthenticated") ||
    combined.includes("login required") ||
    combined.includes("no active session")
  ) {
    return {
      errorCode: "NOT_AUTHENTICATED",
      errorMessage: "检测到已安装 agy CLI，但尚未登录 Google 账号。请在终端运行 `agy` 完成一次登录。",
    };
  }

  if (combined.includes("api key") || combined.includes("byok") || combined.includes("ai studio")) {
    return {
      errorCode: "BYOK_UNSUPPORTED",
      errorMessage: "当前 agy CLI 使用的是自定义 Gemini API Key（BYOK），不支持订阅额度查询。",
    };
  }

  if (err?.killed || combined.includes("timed out") || err?.code === "ETIMEDOUT") {
    return {
      errorCode: "TIMEOUT",
      errorMessage: "调用 agy usage 超时，请检查网络连接后重试。",
    };
  }

  return {
    errorCode: "COMMAND_FAILED",
    errorMessage: (stderr || err?.message || "agy usage 执行失败").trim().slice(0, 300),
  };
}

/**
 * Fetch real-time Antigravity quota by invoking `agy usage --json`.
 */
export async function fetchAgyQuota({ customPath = "", timeoutMs = 20_000 } = {}) {
  const binaryPath = findAgyBinary(customPath);
  const nowMs = Date.now();

  if (!binaryPath) {
    return {
      ok: false,
      errorCode: "NOT_INSTALLED",
      errorMessage: "未检测到 agy CLI。安装并登录一次后即可自动获取你的个人 Pro 实时额度与重置倒计时。",
      binaryPath: null,
      fetchedAt: new Date(nowMs).toISOString(),
      fetchedEpochMs: nowMs,
      groups: [],
    };
  }

  const attempts = [
    ["usage", "--json"],
    ["usage", "--output-format", "json"],
    ["-p", "/usage", "--output-format", "json"],
  ];

  let lastFailure = null;

  for (const args of attempts) {
    try {
      const { stdout, stderr } = await runAgyCommand(binaryPath, args, timeoutMs);
      const parsed = parseAgyUsageOutput(stdout, Date.now());
      if (parsed.ok) {
        return {
          ...parsed,
          binaryPath,
          commandUsed: `agy ${args.join(" ")}`,
        };
      }
      // If stdout wasn't parseable, check if stderr/stdout reveals auth error
      const classified = classifyCliError(stderr, stdout, null);
      if (classified.errorCode === "NOT_AUTHENTICATED" || classified.errorCode === "BYOK_UNSUPPORTED") {
        return {
          ok: false,
          ...classified,
          binaryPath,
          fetchedAt: new Date().toISOString(),
          fetchedEpochMs: Date.now(),
          groups: [],
          raw: stdout || stderr,
        };
      }
      lastFailure = {
        ...parsed,
        binaryPath,
        commandUsed: `agy ${args.join(" ")}`,
        stderr: stderr.slice(0, 400),
      };
    } catch (err) {
      const stderr = err?.stderr || "";
      const stdout = err?.stdout || "";
      const classified = classifyCliError(stderr, stdout, err);
      if (classified.errorCode === "NOT_AUTHENTICATED" || classified.errorCode === "BYOK_UNSUPPORTED") {
        return {
          ok: false,
          ...classified,
          binaryPath,
          fetchedAt: new Date().toISOString(),
          fetchedEpochMs: Date.now(),
          groups: [],
          raw: stdout || stderr,
        };
      }
      lastFailure = {
        ok: false,
        ...classified,
        binaryPath,
        commandUsed: `agy ${args.join(" ")}`,
        fetchedAt: new Date().toISOString(),
        fetchedEpochMs: Date.now(),
        groups: [],
        raw: stdout || stderr,
      };
    }
  }

  return (
    lastFailure || {
      ok: false,
      errorCode: "COMMAND_FAILED",
      errorMessage: "无法从 agy CLI 获取额度信息",
      binaryPath,
      fetchedAt: new Date().toISOString(),
      fetchedEpochMs: Date.now(),
      groups: [],
    }
  );
}
