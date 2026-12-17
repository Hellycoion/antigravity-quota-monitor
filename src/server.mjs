import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { fetchAgyQuota } from "./agy.mjs";
import { QuotaStore, buildTrendSummary } from "./history.mjs";

const APP_URI = "ui://quota-monitor/dashboard.html";
const SERVER_VERSION = "1.0.0";
const CACHE_TTL_MS = 5_000;

function parseArgs(argv) {
  let dataDir = process.env.QUOTA_MONITOR_DATA_DIR || "";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith("--data_dir=")) {
      dataDir = arg.slice("--data_dir=".length);
    }
  }
  if (!dataDir || dataDir.includes("${PLUGIN_DATA}")) {
    dataDir = path.join(os.tmpdir(), "antigravity-quota-monitor");
  }
  return { dataDir };
}

function loadDashboardHtml() {
  const envHtmlPath = process.env.QUOTA_MONITOR_HTML;
  if (envHtmlPath && fs.existsSync(envHtmlPath)) {
    return fs.readFileSync(envHtmlPath, "utf8");
  }

  const candidatePaths = [
    path.join(__dirname, "dashboard.html"),
    path.join(__dirname, "..", "dist", "dashboard.html"),
    path.resolve(process.cwd(), "dist", "dashboard.html"),
  ];

  for (const p of candidatePaths) {
    try {
      if (fs.existsSync(p)) {
        return fs.readFileSync(p, "utf8");
      }
    } catch {
      // continue
    }
  }

  return "<!doctype html><html><body><p>Dashboard bundle missing. Run npm run build.</p></body></html>";
}

function formatSummaryText(snapshot) {
  if (!snapshot.ok) {
    if (snapshot.errorCode === "NOT_INSTALLED") {
      return [
        "未检测到 agy CLI，暂无法拉取实时额度。",
        "请在 PowerShell 运行官方安装命令：",
        "irm https://antigravity.google/cli/install.ps1 | iex",
        "安装完成后在终端运行 `agy` 登录一次 Google 账号，然后在面板点击“立即刷新”即可自动监测。",
      ].join("\n");
    }
    return `额度查询失败（${snapshot.errorCode || "ERROR"}）：${snapshot.errorMessage}`;
  }

  const lines = [];
  if (snapshot.planName) {
    lines.push(`当前方案：${snapshot.planName}`);
  }
  if (snapshot.groups.length === 0) {
    lines.push(snapshot.summaryMessage || "已连接 agy CLI，但未返回模型额度分组数据。");
    return lines.join("\n");
  }

  for (const g of snapshot.groups) {
    const parts = g.buckets.map((b) => {
      const pct = b.remainingPct !== null ? `剩余 ${b.remainingPct}%` : "未知";
      const reset = b.isUnstarted
        ? "满额未计时"
        : b.resetTime
          ? `重置于 ${b.resetTime}`
          : "";
      return `${b.name}: ${pct}${reset ? ` (${reset})` : ""}`;
    });
    lines.push(`- ${g.description}: ${parts.join(" | ")}`);
  }
  lines.push(`更新时间：${snapshot.fetchedAt}`);
  return lines.join("\n");
}

async function main() {
  const { dataDir } = parseArgs(process.argv.slice(2));
  const store = new QuotaStore(dataDir);

  let lastSnapshot = null;
  let lastFetchMs = 0;
  let inFlightPromise = null;

  async function getQuotaPayload({ force = false, trendHoursOverride = null } = {}) {
    const settings = store.loadSettings();
    const trendHours = trendHoursOverride || settings.trendHours || 5;

    const now = Date.now();
    const effectiveCacheMs = Math.max(CACHE_TTL_MS, (settings.intervalSec || 60) * 1000 - 3_000);
    let snapshot;

    if (!force && lastSnapshot && now - lastFetchMs < effectiveCacheMs) {
      snapshot = lastSnapshot;
    } else {
      if (!inFlightPromise) {
        inFlightPromise = fetchAgyQuota({ customPath: settings.agyPath })
          .then((res) => {
            lastSnapshot = res;
            lastFetchMs = Date.now();
            if (res.ok) {
              store.appendSnapshot(res);
            }
            return res;
          })
          .finally(() => {
            inFlightPromise = null;
          });
      }
      snapshot = await inFlightPromise;
    }

    const history = store.loadHistory(Math.max(trendHours, 24));
    const trends = buildTrendSummary(history, snapshot, trendHours);

    return {
      snapshot,
      trends,
      settings,
      serverTimeMs: Date.now(),
      installHints: {
        powershell: "irm https://antigravity.google/cli/install.ps1 | iex",
        cmd: "curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd",
        unix: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
        login: "agy",
      },
    };
  }

  const server = new McpServer({
    name: "quota-monitor",
    version: SERVER_VERSION,
  });

  // 1. Register MCP App UI resource
  server.registerResource(
    "quota-dashboard-ui",
    APP_URI,
    {
      title: "Antigravity 额度监控面板",
      description: "Interactive real-time quota monitor UI for Antigravity.",
      mimeType: "text/html;profile=mcp-app",
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: "text/html;profile=mcp-app",
          text: loadDashboardHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );

  // 2. Primary entrypoint tool (aux_pane + global + inline conversation)
  server.registerTool(
    "open_quota_dashboard",
    {
      title: "额度监控",
      description:
        "打开实时 Antigravity 额度监控面板，并读取当前各模型分组的 5 小时与周剩余额度、重置倒计时及消耗趋势。",
      inputSchema: {
        force: z.boolean().optional().describe("是否忽略短暂缓存立即强制刷新"),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        "com.google.antigravity/ui": {
          entrypoints: [
            { type: "aux_pane", title: "额度监控" },
            { type: "global", title: "额度监控" },
          ],
        },
      },
    },
    async (args = {}) => {
      const payload = await getQuotaPayload({ force: Boolean(args.force) });
      return {
        content: [{ type: "text", text: formatSummaryText(payload.snapshot) }],
        structuredContent: payload,
      };
    }
  );

  // 3. App-only silent polling tool (never seen by the model -> zero tokens)
  server.registerTool(
    "refresh_quota",
    {
      title: "Refresh Quota",
      description: "App-only silent refresh for the quota monitor dashboard.",
      inputSchema: {
        force: z.boolean().optional(),
        trendHours: z.number().optional(),
      },
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async (args = {}) => {
      const payload = await getQuotaPayload({
        force: Boolean(args.force),
        trendHoursOverride: typeof args.trendHours === "number" ? args.trendHours : null,
      });
      return {
        content: [{ type: "text", text: "ok" }],
        structuredContent: payload,
      };
    }
  );

  // 4. App-only settings persistence tool
  server.registerTool(
    "save_settings",
    {
      title: "Save Settings",
      description: "Persist quota monitor preferences on disk.",
      inputSchema: {
        autoRefresh: z.boolean().optional(),
        intervalSec: z.number().optional(),
        trendHours: z.number().optional(),
        agyPath: z.string().optional(),
      },
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async (args = {}) => {
      const settings = store.saveSettings(args);
      // Invalidate cache if agyPath changed
      if (typeof args.agyPath === "string") {
        lastSnapshot = null;
        lastFetchMs = 0;
      }
      const payload = await getQuotaPayload({ force: typeof args.agyPath === "string" });
      return {
        content: [{ type: "text", text: "saved" }],
        structuredContent: { ...payload, settings },
      };
    }
  );

  // 5. App-only clear history tool
  server.registerTool(
    "clear_history",
    {
      title: "Clear History",
      description: "Clear local quota history snapshots.",
      inputSchema: {},
      _meta: {
        ui: {
          visibility: ["app"],
        },
      },
    },
    async () => {
      store.clearHistory();
      const payload = await getQuotaPayload({ force: false });
      return {
        content: [{ type: "text", text: "cleared" }],
        structuredContent: payload,
      };
    }
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  process.stderr.write(`[quota-monitor] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
