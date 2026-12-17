import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseAgyUsageOutput, normalizeResetTime } from "../src/agy.mjs";
import { QuotaStore, buildTrendSummary } from "../src/history.mjs";

test("parseAgyUsageOutput parses standard agy usage --json envelope", () => {
  const sample = JSON.stringify({
    command: {
      name: "usage",
      data: {
        plan_name: "Google AI Pro",
        groups: [
          {
            id: "gemini",
            description: "Gemini models",
            buckets: [
              {
                id: "5h",
                name: "5h",
                window: "5h",
                remaining_fraction: 0.725,
                reset_time: "2026-12-17T10:30:00Z",
              },
              {
                id: "weekly",
                name: "weekly",
                window: "7d",
                remaining_fraction: 1.0,
                reset_time: "1970-01-01T00:00:00Z",
              },
            ],
          },
          {
            id: "partner",
            description: "Claude and GPT models",
            buckets: [
              {
                id: "5h",
                name: "5-hour",
                remaining_fraction: 0.15,
                reset_time: "2026-12-17T08:00:00Z",
              },
            ],
          },
        ],
      },
    },
  });

  const parsed = parseAgyUsageOutput(sample, Date.parse("2026-12-17T06:00:00Z"));
  assert.equal(parsed.ok, true);
  assert.equal(parsed.planName, "Google AI Pro");
  assert.equal(parsed.groups.length, 2);

  const [gemini, partner] = parsed.groups;
  assert.equal(gemini.description, "Gemini models");
  assert.equal(gemini.buckets[0].name, "5 小时滚动额度");
  assert.equal(gemini.buckets[0].remainingPct, 72.5);
  assert.equal(gemini.buckets[0].usedPct, 27.5);
  assert.equal(gemini.buckets[0].isUnstarted, false);
  assert.equal(gemini.buckets[0].resetTime, "2026-12-17T10:30:00.000Z");

  assert.equal(gemini.buckets[1].name, "周额度");
  assert.equal(gemini.buckets[1].remainingPct, 100);
  assert.equal(gemini.buckets[1].isUnstarted, true);
  assert.equal(gemini.buckets[1].resetTime, null);

  assert.equal(partner.buckets[0].remainingPct, 15);
});

test("parseAgyUsageOutput handles NDJSON stream-json output", () => {
  const ndjson = [
    JSON.stringify({ type: "status", message: "fetching" }),
    JSON.stringify({
      type: "command_result",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              description: "Gemini models",
              buckets: [{ id: "5h", remainingFraction: 0.5, resetTime: "2026-12-17T12:00:00Z" }],
            },
          ],
        },
      },
    }),
  ].join("\n");

  const parsed = parseAgyUsageOutput(ndjson);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.groups.length, 1);
  assert.equal(parsed.groups[0].buckets[0].remainingPct, 50);
});

test("parseAgyUsageOutput extracts models from description and sorts 5h before weekly", () => {
  const sample = JSON.stringify({
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            description: "Models within this group: Gemini 4 Neon, Gemini 4 Carbon",
            buckets: [
              { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.78 },
              { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.91 },
            ],
          },
        ],
      },
    },
  });

  const parsed = parseAgyUsageOutput(sample);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.groups[0].description, "Gemini Models");
  assert.deepEqual(parsed.groups[0].models, ["Gemini 4 Neon", "Gemini 4 Carbon"]);
  assert.equal(parsed.groups[0].buckets[0].id, "gemini-5h");
  assert.equal(parsed.groups[0].buckets[0].name, "5 小时滚动额度");
  assert.equal(parsed.groups[0].buckets[1].id, "gemini-weekly");
  assert.equal(parsed.groups[0].buckets[1].name, "周额度");
});

test("normalizeResetTime marks epoch 0 as unstarted", () => {
  assert.equal(normalizeResetTime("1970-01-01T00:00:00Z").isUnstarted, true);
  assert.equal(normalizeResetTime(0).isUnstarted, true);
  assert.equal(normalizeResetTime("2026-12-17T12:00:00Z").isUnstarted, false);
});

test("QuotaStore persists settings and calculates burn rate across resets", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qm-test-"));
  try {
    const store = new QuotaStore(tmpDir);
    const saved = store.saveSettings({ intervalSec: 30, trendHours: 24, autoRefresh: false });
    assert.equal(saved.intervalSec, 30);
    assert.equal(saved.trendHours, 24);
    assert.equal(saved.autoRefresh, false);

    const now = Date.now();
    // Simulate a reset (20% -> 100%) followed by a steady drop (100% -> 80% over 1 hour)
    const history = [
      { ts: now - 7200_000, groups: [{ id: "g1", description: "Gemini", buckets: [{ id: "5h", name: "5h", remainingPct: 20 }] }] },
      { ts: now - 3600_000, groups: [{ id: "g1", description: "Gemini", buckets: [{ id: "5h", name: "5h", remainingPct: 100 }] }] },
      { ts: now, groups: [{ id: "g1", description: "Gemini", buckets: [{ id: "5h", name: "5h", remainingPct: 80 }] }] },
    ];

    const summary = buildTrendSummary(history, null, 5);
    assert.equal(summary.series.length, 1);
    assert.equal(summary.series[0].burnRatePctPerHour, 20);
    assert.equal(summary.series[0].etaHoursToEmpty, 4);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Bundled MCP server responds to initialize, tools/list, resources/list, and open_quota_dashboard", async () => {
  const serverPath = path.resolve(process.cwd(), "dist", "server.cjs");
  assert.equal(fs.existsSync(serverPath), true, "dist/server.cjs must exist before running test");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "qm-mcp-"));
  const child = spawn(process.execPath, [serverPath, `--data-dir=${tmpDir}`], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = new Map();
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.id !== undefined) {
        responses.set(msg.id, msg);
      }
    }
  });

  const send = (msg) => {
    child.stdin.write(JSON.stringify(msg) + "\n");
  };

  const waitForId = async (id, timeoutMs = 8000) => {
    const start = Date.now();
    while (!responses.has(id)) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for JSON-RPC response id=${id}`);
      }
      await new Promise((r) => setTimeout(r, 40));
    }
    return responses.get(id);
  };

  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test-client", version: "1.0.0" },
      },
    });
    const initRes = await waitForId(1);
    assert.ok(initRes.result?.serverInfo?.name === "quota-monitor");

    send({ jsonrpc: "2.0", method: "notifications/initialized" });

    send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const toolsRes = await waitForId(2);
    const toolNames = toolsRes.result.tools.map((t) => t.name);
    assert.ok(toolNames.includes("open_quota_dashboard"));
    assert.ok(toolNames.includes("refresh_quota"));
    assert.ok(toolNames.includes("save_settings"));

    const openTool = toolsRes.result.tools.find((t) => t.name === "open_quota_dashboard");
    assert.equal(openTool._meta?.ui?.resourceUri, "ui://quota-monitor/dashboard.html");
    assert.equal(openTool._meta?.["com.google.antigravity/ui"]?.entrypoints?.length, 2);

    const refreshTool = toolsRes.result.tools.find((t) => t.name === "refresh_quota");
    assert.deepEqual(refreshTool._meta?.ui?.visibility, ["app"]);

    send({
      jsonrpc: "2.0",
      id: 3,
      method: "resources/read",
      params: { uri: "ui://quota-monitor/dashboard.html" },
    });
    const resRead = await waitForId(3);
    const htmlContent = resRead.result?.contents?.[0];
    assert.equal(htmlContent?.mimeType, "text/html;profile=mcp-app");
    assert.ok(htmlContent?.text?.includes("<!doctype html>"));
    assert.ok(htmlContent?.text?.length > 1000);

    send({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "open_quota_dashboard", arguments: {} },
    });
    const callRes = await waitForId(4, 25_000);
    assert.ok(callRes.result?.structuredContent?.snapshot);
    assert.ok(callRes.result?.structuredContent?.settings);
  } finally {
    child.kill();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
