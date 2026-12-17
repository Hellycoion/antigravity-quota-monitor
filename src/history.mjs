import fs from "node:fs";
import path from "node:path";

const DEFAULT_SETTINGS = {
  autoRefresh: true,
  intervalSec: 60,
  trendHours: 5,
  agyPath: "",
};

const MAX_RETENTION_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_HISTORY_RECORDS = 3000;

export class QuotaStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.settingsFile = path.join(dataDir, "settings.json");
    this.historyFile = path.join(dataDir, "history.jsonl");
    this._ensureDir();
  }

  _ensureDir() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
    } catch {
      // ignore
    }
  }

  loadSettings() {
    try {
      if (fs.existsSync(this.settingsFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.settingsFile, "utf8"));
        return sanitizeSettings({ ...DEFAULT_SETTINGS, ...parsed });
      }
    } catch {
      // ignore corrupted file
    }
    return { ...DEFAULT_SETTINGS };
  }

  saveSettings(patch = {}) {
    const current = this.loadSettings();
    const next = sanitizeSettings({ ...current, ...patch });
    this._ensureDir();
    fs.writeFileSync(this.settingsFile, JSON.stringify(next, null, 2), "utf8");
    return next;
  }

  appendSnapshot(snapshot) {
    if (!snapshot || !snapshot.ok || !Array.isArray(snapshot.groups) || snapshot.groups.length === 0) {
      return;
    }
    const entry = {
      ts: snapshot.fetchedEpochMs || Date.now(),
      groups: snapshot.groups.map((g) => ({
        id: g.id,
        description: g.description,
        buckets: g.buckets.map((b) => ({
          id: b.id,
          name: b.name,
          remainingPct: b.remainingPct,
          resetTime: b.resetTime,
        })),
      })),
    };

    // Deduplicate back-to-back identical snapshots within 25 seconds to keep history clean
    const existing = this.loadHistory();
    const last = existing[existing.length - 1];
    if (last && entry.ts - last.ts < 25_000 && sameBucketValues(last, entry)) {
      return;
    }

    this._ensureDir();
    fs.appendFileSync(this.historyFile, JSON.stringify(entry) + "\n", "utf8");

    if (existing.length + 1 > MAX_HISTORY_RECORDS) {
      this._prune(existing.concat(entry));
    }
  }

  loadHistory(hours = 168) {
    try {
      if (!fs.existsSync(this.historyFile)) return [];
      const content = fs.readFileSync(this.historyFile, "utf8");
      const cutoff = Date.now() - Math.max(1, hours) * 3600 * 1000;
      const lines = content.split(/\r?\n/).filter(Boolean);
      const out = [];
      for (const line of lines) {
        try {
          const item = JSON.parse(line);
          if (item && typeof item.ts === "number" && item.ts >= cutoff) {
            out.push(item);
          }
        } catch {
          // skip malformed line
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  clearHistory() {
    try {
      if (fs.existsSync(this.historyFile)) {
        fs.unlinkSync(this.historyFile);
      }
    } catch {
      // ignore
    }
  }

  _prune(records) {
    const cutoff = Date.now() - MAX_RETENTION_MS;
    const kept = records.filter((r) => r.ts >= cutoff).slice(-MAX_HISTORY_RECORDS);
    const body = kept.map((r) => JSON.stringify(r)).join("\n") + (kept.length ? "\n" : "");
    fs.writeFileSync(this.historyFile, body, "utf8");
  }
}

function sanitizeSettings(raw) {
  const intervalNum = Number(raw.intervalSec);
  const allowedIntervals = [15, 30, 60, 120, 300];
  const intervalSec = allowedIntervals.includes(intervalNum)
    ? intervalNum
    : Math.max(15, Math.min(600, Number.isFinite(intervalNum) ? Math.round(intervalNum) : 60));

  const trendNum = Number(raw.trendHours);
  const trendHours = [5, 24, 168].includes(trendNum) ? trendNum : 5;

  return {
    autoRefresh: Boolean(raw.autoRefresh),
    intervalSec,
    trendHours,
    agyPath: typeof raw.agyPath === "string" ? raw.agyPath.trim() : "",
  };
}

function sameBucketValues(a, b) {
  const flatA = (a.groups || []).flatMap((g) => (g.buckets || []).map((x) => `${g.id}:${x.id}:${x.remainingPct}`));
  const flatB = (b.groups || []).flatMap((g) => (g.buckets || []).map((x) => `${g.id}:${x.id}:${x.remainingPct}`));
  return flatA.join("|") === flatB.join("|");
}

/**
 * Build per-bucket series and burn-rate metrics for the requested time window.
 */
export function buildTrendSummary(history, currentSnapshot, trendHours = 5) {
  const cutoff = Date.now() - trendHours * 3600 * 1000;
  const points = (history || []).filter((h) => h.ts >= cutoff);

  const seriesMap = new Map();

  for (const pt of points) {
    for (const g of pt.groups || []) {
      for (const b of g.buckets || []) {
        if (typeof b.remainingPct !== "number") continue;
        const key = `${g.id}::${b.id}`;
        if (!seriesMap.has(key)) {
          seriesMap.set(key, {
            key,
            groupId: g.id,
            groupDescription: g.description,
            bucketId: b.id,
            bucketName: b.name,
            points: [],
          });
        }
        seriesMap.get(key).points.push({ ts: pt.ts, pct: b.remainingPct });
      }
    }
  }

  // Ensure current snapshot buckets exist even if history only has 1 point
  if (currentSnapshot?.ok) {
    for (const g of currentSnapshot.groups || []) {
      for (const b of g.buckets || []) {
        if (typeof b.remainingPct !== "number") continue;
        const key = `${g.id}::${b.id}`;
        if (!seriesMap.has(key)) {
          seriesMap.set(key, {
            key,
            groupId: g.id,
            groupDescription: g.description,
            bucketId: b.id,
            bucketName: b.name,
            points: [{ ts: currentSnapshot.fetchedEpochMs || Date.now(), pct: b.remainingPct }],
          });
        }
      }
    }
  }

  const series = [];
  for (const item of seriesMap.values()) {
    const pts = item.points;
    let burnRatePctPerHour = null;
    let etaHoursToEmpty = null;

    if (pts.length >= 2) {
      // Find the most recent continuous non-reset segment (ignore upward jumps > 5% which mean a quota reset)
      let segStart = pts.length - 1;
      for (let i = pts.length - 1; i > 0; i--) {
        if (pts[i].pct - pts[i - 1].pct > 5) {
          break;
        }
        segStart = i - 1;
      }

      const first = pts[segStart];
      const last = pts[pts.length - 1];
      const elapsedHours = (last.ts - first.ts) / 3_600_000;
      const drop = first.pct - last.pct;

      if (elapsedHours >= 0.02 && drop > 0.2) {
        burnRatePctPerHour = Math.round((drop / elapsedHours) * 10) / 10;
        if (last.pct > 0 && burnRatePctPerHour > 0) {
          etaHoursToEmpty = Math.round((last.pct / burnRatePctPerHour) * 10) / 10;
        }
      } else if (elapsedHours >= 0.02) {
        burnRatePctPerHour = 0;
      }
    }

    series.push({
      ...item,
      burnRatePctPerHour,
      etaHoursToEmpty,
    });
  }

  return {
    trendHours,
    sampleCount: points.length,
    series,
  };
}
