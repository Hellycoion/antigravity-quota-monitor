import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const SERIES_COLORS = [
  "#2563eb",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
];

const state = {
  payload: null,
  loading: false,
  settingsOpen: false,
  copiedKey: "",
  nextPollAtMs: null,
  pollTimer: null,
  tickTimer: null,
  inFlight: false,
  errorBanner: "",
};

const app = new App({ name: "Antigravity Quota Monitor", version: "1.0.0" }, {});

function applyThemeContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute("data-theme", ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

// Register handlers BEFORE app.connect() so no initial notification is missed
app.ontoolinput = () => {
  if (!state.payload) {
    state.loading = true;
    render();
  }
};

app.ontoolresult = (result) => {
  state.loading = false;
  state.errorBanner = "";
  if (result?.structuredContent) {
    state.payload = result.structuredContent;
    scheduleAutoPoll();
  }
  render();
};

app.onhostcontextchanged = (ctx) => {
  applyThemeContext(ctx);
};

async function init() {
  try {
    await app.connect();
    applyThemeContext(app.getHostContext());
  } catch (err) {
    state.errorBanner = `宿主连接失败：${err?.message || err}`;
    render();
    return;
  }

  // Start 1-second local countdown & next-poll ticker
  state.tickTimer = window.setInterval(updateCountdownsOnly, 1000);

  // If no initial payload arrived shortly after connect, trigger an app-only fetch
  window.setTimeout(() => {
    if (!state.payload && !state.inFlight) {
      triggerRefresh(false);
    }
  }, 300);
}

function scheduleAutoPoll() {
  if (state.pollTimer) {
    window.clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
  const settings = state.payload?.settings;
  if (!settings || !settings.autoRefresh) {
    state.nextPollAtMs = null;
    return;
  }
  const intervalMs = Math.max(15, Number(settings.intervalSec) || 60) * 1000;
  state.nextPollAtMs = Date.now() + intervalMs;
  state.pollTimer = window.setTimeout(() => {
    triggerRefresh(false);
  }, intervalMs);
}

async function triggerRefresh(force = true, trendHoursOverride = null) {
  if (state.inFlight) return;
  state.inFlight = true;
  state.loading = true;
  state.errorBanner = "";
  render();

  try {
    const args = { force };
    if (typeof trendHoursOverride === "number") {
      args.trendHours = trendHoursOverride;
    }
    const res = await app.callServerTool({
      name: "refresh_quota",
      arguments: args,
    });
    if (res?.structuredContent) {
      state.payload = res.structuredContent;
    }
  } catch (err) {
    state.errorBanner = `刷新失败：${err?.message || err}`;
  } finally {
    state.inFlight = false;
    state.loading = false;
    scheduleAutoPoll();
    render();
  }
}

async function updateSettings(patch) {
  if (state.inFlight) return;
  state.inFlight = true;
  state.loading = true;
  state.errorBanner = "";
  render();

  try {
    const res = await app.callServerTool({
      name: "save_settings",
      arguments: patch,
    });
    if (res?.structuredContent) {
      state.payload = res.structuredContent;
    }
  } catch (err) {
    state.errorBanner = `保存设置失败：${err?.message || err}`;
  } finally {
    state.inFlight = false;
    state.loading = false;
    scheduleAutoPoll();
    render();
  }
}

async function clearHistory() {
  if (state.inFlight) return;
  state.inFlight = true;
  try {
    const res = await app.callServerTool({
      name: "clear_history",
      arguments: {},
    });
    if (res?.structuredContent) {
      state.payload = res.structuredContent;
    }
  } catch (err) {
    state.errorBanner = `清空历史失败：${err?.message || err}`;
  } finally {
    state.inFlight = false;
    render();
  }
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDurationMs(ms) {
  if (ms <= 0) return "即将重置";
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (days > 0) return `${days}天 ${hours}小时 ${mins}分`;
  if (hours > 0) return `${hours}小时 ${mins}分 ${secs}秒`;
  if (mins > 0) return `${mins}分 ${secs}秒`;
  return `${secs}秒`;
}

function formatClock(isoString) {
  if (!isoString) return "";
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  const mo = d.getMonth() + 1;
  const da = d.getDate();
  return `${mo}/${da} ${hh}:${mm}`;
}

function getTone(pct) {
  if (pct === null || pct === undefined) return "warn";
  if (pct > 50) return "ok";
  if (pct >= 20) return "warn";
  return "danger";
}

function buildCountdownText(bucket) {
  if (bucket.isUnstarted) {
    return "满额 · 使用后开始计时";
  }
  if (!bucket.resetEpochMs) {
    return "暂无重置时间";
  }
  const diff = bucket.resetEpochMs - Date.now();
  const clock = formatClock(bucket.resetTime);
  if (diff <= 0) {
    return "已到重置时间（点击刷新同步）";
  }
  return `距重置 ${formatDurationMs(diff)}（${clock}）`;
}

function updateCountdownsOnly() {
  const nodes = document.querySelectorAll("[data-reset-epoch]");
  for (const el of nodes) {
    const epoch = Number(el.getAttribute("data-reset-epoch"));
    const iso = el.getAttribute("data-reset-iso") || "";
    if (!Number.isFinite(epoch) || epoch <= 0) continue;
    const diff = epoch - Date.now();
    const clock = formatClock(iso);
    el.textContent =
      diff <= 0
        ? "已到重置时间（点击刷新同步）"
        : `距重置 ${formatDurationMs(diff)}（${clock}）`;
  }

  const nextPollEl = document.getElementById("next-poll-text");
  if (nextPollEl) {
    if (state.nextPollAtMs) {
      const rem = Math.max(0, Math.ceil((state.nextPollAtMs - Date.now()) / 1000));
      nextPollEl.textContent = `下次静默刷新：${rem}s`;
    } else {
      nextPollEl.textContent = "自动刷新已暂停";
    }
  }
}

function renderTrendChart(trends) {
  const series = (trends?.series || []).filter((s) => s.points && s.points.length >= 2);
  if (series.length === 0) {
    const count = trends?.sampleCount || 0;
    return `<div class="empty-chart">
      已采样 ${count} 个时间点。保持面板打开或多次刷新后，这里会自动绘制各窗口的额度消耗曲线。
    </div>`;
  }

  const width = 560;
  const height = 150;
  const padL = 34;
  const padR = 12;
  const padT = 12;
  const padB = 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  let minTs = Infinity;
  let maxTs = -Infinity;
  for (const s of series) {
    for (const p of s.points) {
      if (p.ts < minTs) minTs = p.ts;
      if (p.ts > maxTs) maxTs = p.ts;
    }
  }
  if (maxTs <= minTs) maxTs = minTs + 60_000;

  const xOf = (ts) => padL + ((ts - minTs) / (maxTs - minTs)) * plotW;
  const yOf = (pct) => padT + ((100 - Math.max(0, Math.min(100, pct))) / 100) * plotH;

  const yTicks = [100, 50, 0];
  const gridLines = yTicks
    .map((v) => {
      const y = yOf(v).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="currentColor" stroke-opacity="0.1" stroke-dasharray="${v === 0 ? "" : "3 3"}" />
        <text x="${padL - 6}" y="${Number(y) + 3.5}" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.55">${v}%</text>
      `;
    })
    .join("");

  const startLabel = formatClock(new Date(minTs).toISOString());
  const endLabel = formatClock(new Date(maxTs).toISOString());

  const paths = series
    .map((s, idx) => {
      const color = SERIES_COLORS[idx % SERIES_COLORS.length];
      const d = s.points
        .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.ts).toFixed(1)},${yOf(p.pct).toFixed(1)}`)
        .join(" ");
      const last = s.points[s.points.length - 1];
      return `
        <path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />
        <circle cx="${xOf(last.ts).toFixed(1)}" cy="${yOf(last.pct).toFixed(1)}" r="3.2" fill="${color}" />
      `;
    })
    .join("");

  const legend = series
    .map((s, idx) => {
      const color = SERIES_COLORS[idx % SERIES_COLORS.length];
      const label = `${s.groupDescription} · ${s.bucketName}`;
      return `<span class="legend-item"><span class="legend-swatch" style="background:${color}"></span>${escapeHtml(label)}</span>`;
    })
    .join("");

  return `
    <div class="chart-wrap">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none">
        ${gridLines}
        ${paths}
        <text x="${padL}" y="${height - 6}" text-anchor="start" font-size="10" fill="currentColor" fill-opacity="0.5">${escapeHtml(startLabel)}</text>
        <text x="${width - padR}" y="${height - 6}" text-anchor="end" font-size="10" fill="currentColor" fill-opacity="0.5">${escapeHtml(endLabel)}</text>
      </svg>
    </div>
    <div class="legend">${legend}</div>
  `;
}

function renderSetupCard(snapshot, installHints) {
  const isAuth = snapshot.errorCode === "NOT_AUTHENTICATED";
  const psCmd = installHints?.powershell || "irm https://antigravity.google/cli/install.ps1 | iex";
  const loginCmd = installHints?.login || "agy";

  return `
    <div class="card setup-card">
      <h2 class="setup-title">${isAuth ? "还差一步：登录 agy CLI" : "首次使用：连接官方 agy CLI 数据源"}</h2>
      <p class="setup-desc">${escapeHtml(snapshot.errorMessage)}</p>

      ${
        !isAuth
          ? `
        <div class="step-box">
          <span class="step-label">第 1 步 · 在 PowerShell 中安装官方 agy CLI（仅需一次）</span>
          <div class="code-row">
            <code class="code-snippet">${escapeHtml(psCmd)}</code>
            <button class="btn" data-copy="${escapeHtml(psCmd)}" data-copy-key="ps">
              ${state.copiedKey === "ps" ? "已复制" : "复制"}
            </button>
          </div>
        </div>
      `
          : ""
      }

      <div class="step-box">
        <span class="step-label">${isAuth ? "在终端运行以下命令完成 Google 登录" : "第 2 步 · 终端运行一次 agy 完成 Google 账号登录（自动识别你的个人 Pro）"}</span>
        <div class="code-row">
          <code class="code-snippet">${escapeHtml(loginCmd)}</code>
          <button class="btn" data-copy="${escapeHtml(loginCmd)}" data-copy-key="login">
            ${state.copiedKey === "login" ? "已复制" : "复制"}
          </button>
        </div>
      </div>

      <div class="controls" style="justify-content: flex-end; margin-top: 2px;">
        <button class="btn" id="btn-toggle-settings-inline">手动指定 agy 路径</button>
        <button class="btn btn-primary" id="btn-retry-now" ${state.loading ? "disabled" : ""}>
          ${state.loading ? "检测中…" : "重新检测"}
        </button>
      </div>
    </div>
  `;
}

function findBurnMeta(trends, groupId, bucketId) {
  const key = `${groupId}::${bucketId}`;
  const found = (trends?.series || []).find((s) => s.key === key);
  if (!found || found.burnRatePctPerHour === null || found.burnRatePctPerHour === undefined) {
    return "";
  }
  if (found.burnRatePctPerHour === 0) {
    return `<span class="burn-chip">近期平稳</span>`;
  }
  const eta =
    found.etaHoursToEmpty !== null && found.etaHoursToEmpty < 200
      ? ` · 约 ${found.etaHoursToEmpty}h 用尽`
      : "";
  return `<span class="burn-chip">-${found.burnRatePctPerHour}%/时${eta}</span>`;
}

function renderGroups(snapshot, trends) {
  if (!snapshot.groups || snapshot.groups.length === 0) {
    return `
      <div class="card">
        <h2 class="card-title">暂无额度分组数据</h2>
        <p class="setup-desc">${escapeHtml(snapshot.summaryMessage || "agy usage 已返回结果，但没有包含模型额度窗口，请展开下方“查看原始返回”核对字段。")}</p>
      </div>
    `;
  }

  const cards = snapshot.groups
    .map((group) => {
      const modelTags =
        group.models && group.models.length > 0
          ? `<div class="model-tags">${group.models.map((m) => `<span class="model-tag">${escapeHtml(m)}</span>`).join("")}</div>`
          : "";

      const bucketsHtml = group.buckets
        .map((b) => {
          const pct = b.remainingPct;
          const tone = getTone(pct);
          const pctLabel = pct !== null ? `${pct}%` : "--";
          const fillWidth = pct !== null ? Math.max(0, Math.min(100, pct)) : 0;
          const burnHtml = findBurnMeta(trends, group.id, b.id);

          return `
            <div class="bucket">
              <div class="bucket-row">
                <span class="bucket-name">${escapeHtml(b.name)}</span>
                <span class="bucket-pct tone-${tone}">${pctLabel}</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill fill-${tone}" style="width: ${fillWidth}%"></div>
              </div>
              <div class="bucket-meta">
                <span class="countdown" ${
                  b.resetEpochMs
                    ? `data-reset-epoch="${b.resetEpochMs}" data-reset-iso="${escapeHtml(b.resetTime || "")}"`
                    : ""
                }>${escapeHtml(buildCountdownText(b))}</span>
                ${burnHtml}
              </div>
            </div>
          `;
        })
        .join("");

      return `
        <section class="card">
          <div>
            <div class="card-header">
              <h2 class="card-title">${escapeHtml(group.description)}</h2>
            </div>
            ${modelTags}
          </div>
          ${bucketsHtml}
        </section>
      `;
    })
    .join("");

  return `<div class="cards-grid">${cards}</div>`;
}

function renderSettingsPanel(settings) {
  return `
    <div class="settings-panel">
      <div class="field-row">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="chk-auto" ${settings.autoRefresh ? "checked" : ""} />
          <span>后台自动静默刷新（不消耗模型额度）</span>
        </label>
        <select class="select" id="sel-interval">
          ${[15, 30, 60, 120, 300]
            .map(
              (sec) =>
                `<option value="${sec}" ${settings.intervalSec === sec ? "selected" : ""}>每 ${
                  sec >= 60 ? `${sec / 60} 分钟` : `${sec} 秒`
                }</option>`
            )
            .join("")}
        </select>
      </div>
      <div class="field-col">
        <label for="inp-agy-path" style="font-size:11.5px;color:var(--text-secondary);">
          自定义 agy 可执行文件路径（留空则自动查找）
        </label>
        <div style="display:flex;gap:6px;">
          <input class="input" id="inp-agy-path" placeholder="例如 C:\\Users\\...\\agy.exe" value="${escapeHtml(settings.agyPath || "")}" />
          <button class="btn btn-primary" id="btn-save-path">保存</button>
        </div>
      </div>
    </div>
  `;
}

function render() {
  const root = document.getElementById("root");
  if (!root) return;

  if (!state.payload) {
    root.innerHTML = `
      <div class="loading-shell">
        <div class="spinner"></div>
        <p>${escapeHtml(state.errorBanner || "正在读取 Antigravity 实时额度…")}</p>
        ${
          state.errorBanner
            ? `<button class="btn btn-primary" id="btn-refresh">重试</button>`
            : ""
        }
      </div>
    `;
    bindEvents();
    return;
  }

  const { snapshot, trends, settings, installHints } = state.payload;
  const dotClass = !snapshot.ok ? "error" : settings.autoRefresh ? "live" : "paused";
  const planPill = snapshot.planName ? `<span class="pill">${escapeHtml(snapshot.planName)}</span>` : "";
  const updatedClock = formatClock(snapshot.fetchedAt) || "--:--";
  const nextRem = state.nextPollAtMs
    ? `下次静默刷新：${Math.max(0, Math.ceil((state.nextPollAtMs - Date.now()) / 1000))}s`
    : "自动刷新已暂停";

  const rawText =
    typeof snapshot.raw === "string"
      ? snapshot.raw
      : snapshot.raw
        ? JSON.stringify(snapshot.raw, null, 2)
        : "";

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <span class="status-dot ${dotClass}" title="${!snapshot.ok ? "连接异常" : settings.autoRefresh ? "自动监测中" : "已暂停"}"></span>
        <h1 class="title">额度监控</h1>
        ${planPill}
      </div>
      <div class="controls">
        <button class="btn btn-icon" id="btn-toggle-auto" title="${settings.autoRefresh ? "暂停自动刷新" : "开启自动刷新"}">
          ${settings.autoRefresh ? "⏸" : "▶"} ${settings.intervalSec >= 60 ? `${settings.intervalSec / 60}m` : `${settings.intervalSec}s`}
        </button>
        <button class="btn" id="btn-refresh" ${state.loading ? "disabled" : ""}>
          <span class="${state.loading ? "spin-sm" : ""}">↻</span> ${state.loading ? "刷新中" : "刷新"}
        </button>
        <button class="btn btn-icon" id="btn-settings" title="设置">⚙</button>
      </div>
    </header>

    ${state.errorBanner ? `<div class="card" style="border-color:var(--danger);color:var(--danger);padding:9px 12px;">${escapeHtml(state.errorBanner)}</div>` : ""}

    ${state.settingsOpen ? renderSettingsPanel(settings) : ""}

    ${snapshot.ok ? renderGroups(snapshot, trends) : renderSetupCard(snapshot, installHints)}

    ${
      snapshot.ok
        ? `
      <section class="card">
        <div class="card-header">
          <h2 class="card-title">消耗趋势</h2>
          <div style="display:flex;align-items:center;gap:6px;">
            <div class="seg-tabs">
              ${[
                { h: 5, label: "5小时" },
                { h: 24, label: "24小时" },
                { h: 168, label: "7天" },
              ]
                .map(
                  (t) =>
                    `<button class="seg-tab ${settings.trendHours === t.h ? "active" : ""}" data-trend-hours="${t.h}">${t.label}</button>`
                )
                .join("")}
            </div>
            ${
              (trends?.sampleCount || 0) > 0
                ? `<button class="btn btn-ghost" id="btn-clear-history" style="padding:3px 6px;font-size:11px;">清空</button>`
                : ""
            }
          </div>
        </div>
        ${renderTrendChart(trends)}
      </section>
    `
        : ""
    }

    <footer class="footer">
      <span>上次同步：${escapeHtml(updatedClock)}${snapshot.binaryPath ? " · agy CLI" : ""}</span>
      <span id="next-poll-text">${escapeHtml(nextRem)}</span>
    </footer>

    ${
      rawText
        ? `
      <details class="raw-details">
        <summary>查看原始 agy 返回数据（调试）</summary>
        <pre class="raw-pre">${escapeHtml(rawText)}</pre>
      </details>
    `
        : ""
    }
  `;

  bindEvents();
}

function bindEvents() {
  document.getElementById("btn-refresh")?.addEventListener("click", () => triggerRefresh(true));
  document.getElementById("btn-retry-now")?.addEventListener("click", () => triggerRefresh(true));

  document.getElementById("btn-settings")?.addEventListener("click", () => {
    state.settingsOpen = !state.settingsOpen;
    render();
  });

  document.getElementById("btn-toggle-settings-inline")?.addEventListener("click", () => {
    state.settingsOpen = true;
    render();
  });

  document.getElementById("btn-toggle-auto")?.addEventListener("click", () => {
    const cur = state.payload?.settings?.autoRefresh ?? true;
    updateSettings({ autoRefresh: !cur });
  });

  document.getElementById("chk-auto")?.addEventListener("change", (e) => {
    updateSettings({ autoRefresh: e.target.checked });
  });

  document.getElementById("sel-interval")?.addEventListener("change", (e) => {
    updateSettings({ intervalSec: Number(e.target.value) });
  });

  document.getElementById("btn-save-path")?.addEventListener("click", () => {
    const val = document.getElementById("inp-agy-path")?.value || "";
    updateSettings({ agyPath: val });
  });

  document.getElementById("btn-clear-history")?.addEventListener("click", () => {
    clearHistory();
  });

  for (const btn of document.querySelectorAll("[data-trend-hours]")) {
    btn.addEventListener("click", () => {
      const hours = Number(btn.getAttribute("data-trend-hours"));
      updateSettings({ trendHours: hours });
    });
  }

  for (const btn of document.querySelectorAll("[data-copy]")) {
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy") || "";
      const key = btn.getAttribute("data-copy-key") || "";
      try {
        await navigator.clipboard.writeText(text);
        state.copiedKey = key;
        render();
        window.setTimeout(() => {
          if (state.copiedKey === key) {
            state.copiedKey = "";
            render();
          }
        }, 1800);
      } catch {
        // Clipboard API may be blocked in sandboxed iframe; select fallback not needed
      }
    });
  }
}

init();
