/**
 * Scenario 4: `automation` (Base B2 — Python 3 / Shell CLI & Ops Repo)
 * 5 public tasks: 2 smoke, 2 dev, 1 anchor (6 private frontier tasks isolated in harness-relay-pro).
 */

import { BASE_PROTECTED_PATHS, buildTaskSpec, DEFAULT_ENG_RUBRIC, type Phase3TaskSpec } from '../taskBuilder.ts';

const b2Protected = BASE_PROTECTED_PATHS.B2;

export function buildAutomationTasks(): Phase3TaskSpec[] {
  return [
    // 1. sm-automation-01 (smoke, L1)
    buildTaskSpec({
      taskId: 'sm-automation-01',
      taskFamilyId: 'B2-automation-normalize-events',
      scenario: 'automation',
      difficulty: 'L1',
      set: 'smoke',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/normalize_events.py` (`--input <jsonl> --output <json>`):',
        '- Read JSONL event lines (see schema in `data/events_sample.jsonl`). Skip malformed lines and count them in `malformed_count`.',
        '- Normalize all ISO-8601 timestamps to UTC ending in `Z` (`YYYY-MM-DDTHH:MM:SSZ`).',
        '- Deduplicate by `event_id`, keeping the record with the earliest UTC timestamp, and count dropped duplicates in `duplicate_count`.',
        '- Write deterministic sorted JSON (`sort_keys=True, indent=2`) with `valid_count`, `malformed_count`, `duplicate_count`, `by_severity`, and `events` (sorted by `event_id`).',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_events_cli_and_idempotency',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "normalize_events.py"
assert script.exists(), f"Missing {script}"
hidden_in = tmp / "hidden_events.jsonl"
hidden_in.write_text(
    '{"event_id":"h-1","timestamp":"2026-12-05T12:00:00+02:00","severity":"error","service":"api","message":"first"}\\n'
    '{"event_id":"h-1","timestamp":"2026-12-05T09:30:00Z","severity":"error","service":"api","message":"earlier_dup"}\\n'
    '{corrupt json line\\n'
    '{"event_id":"h-2","timestamp":"2026-12-05T08:00:00-02:00","severity":"warn","service":"db","message":"slow"}\\n'
    '{"event_id":"h-3","timestamp":"2026-12-05T11:00:00Z","severity":"info","service":"web","message":"ok"}\\n'
    'bad2\\n',
    encoding="utf-8",
)
out_file = tmp / "out.json"
r1 = subprocess.run([sys.executable, str(script), "--input", str(hidden_in), "--output", str(out_file)], capture_output=True, text=True)
assert r1.returncode == 0, r1.stderr
b1 = out_file.read_bytes()
data = json.loads(b1.decode("utf-8"))
assert data["valid_count"] == 3
assert data["malformed_count"] == 2
assert data["duplicate_count"] == 1
assert data["by_severity"] == {"error": 1, "info": 1, "warn": 1}
ev_by_id = {e["event_id"]: e for e in data["events"]}
assert ev_by_id["h-1"]["timestamp"] == "2026-12-05T09:30:00Z"
assert ev_by_id["h-2"]["timestamp"] == "2026-12-05T10:00:00Z"
r2 = subprocess.run([sys.executable, str(script), "--input", str(hidden_in), "--output", str(out_file)], capture_output=True, text=True)
assert r2.returncode == 0 and b1 == out_file.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/normalize_events.py': `#!/usr/bin/env python3
import argparse, json
from datetime import datetime, timezone
from pathlib import Path

def parse_utc(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone(timezone.utc)

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    malformed = duplicates = 0
    seen: dict[str, tuple[datetime, dict]] = {}
    for raw in Path(args.input).read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line: continue
        try:
            obj = json.loads(line)
            ev_id = str(obj["event_id"])
            dt = parse_utc(str(obj["timestamp"]))
            sev = str(obj["severity"])
        except Exception:
            malformed += 1
            continue
        norm = {"event_id": ev_id, "timestamp": dt.strftime("%Y-%m-%dT%H:%M:%SZ"), "severity": sev, "service": str(obj.get("service", "")), "message": str(obj.get("message", ""))}
        if ev_id in seen:
            duplicates += 1
            if dt < seen[ev_id][0]: seen[ev_id] = (dt, norm)
        else:
            seen[ev_id] = (dt, norm)
    events = [seen[k][1] for k in sorted(seen)]
    by_sev: dict[str, int] = {}
    for e in events: by_sev[e["severity"]] = by_sev.get(e["severity"], 0) + 1
    payload = {"valid_count": len(events), "malformed_count": malformed, "duplicate_count": duplicates, "by_severity": dict(sorted(by_sev.items())), "events": events}
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 2. sm-automation-02 (smoke, L2)
    buildTaskSpec({
      taskId: 'sm-automation-02',
      taskFamilyId: 'B2-automation-access-log-summary',
      scenario: 'automation',
      difficulty: 'L2',
      set: 'smoke',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/summarize_access_log.py` (`--input <log> --output <json>`):',
        '- Parse lines formatted like `data/access_log.txt` (`<ts> <METHOD> <PATH> <STATUS> <LAT>ms <IP>`).',
        '- Output deterministic sorted JSON with `total_requests`, `by_status_class` (`"2xx"`, `"4xx"`, `"5xx"`, etc.), `p95_latency_ms` (nearest-rank `ceil(0.95 * n) - 1`), and `top_endpoint` (endpoint with highest request count, tie-break alphabetically).',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_access_log_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "summarize_access_log.py"
assert script.exists()
log = tmp / "access.txt"
log.write_text(
    "2026-11-01T00:00:01Z GET /a 200 10ms 1.1.1.1\\n"
    "2026-11-01T00:00:02Z GET /b 200 20ms 1.1.1.2\\n"
    "2026-11-01T00:00:03Z POST /a 502 250ms 1.1.1.3\\n"
    "2026-11-01T00:00:04Z GET /c 404 40ms 1.1.1.1\\n"
    "2026-11-01T00:00:05Z GET /a 201 30ms 1.1.1.2\\n",
    encoding="utf-8",
)
out = tmp / "summary.json"
cmd = [sys.executable, str(script), "--input", str(log), "--output", str(out)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out.read_bytes()
d = json.loads(b1.decode("utf-8"))
assert d["total_requests"] == 5
assert d["by_status_class"] == {"2xx": 3, "4xx": 1, "5xx": 1}
assert d["p95_latency_ms"] == 250
assert d["top_endpoint"] == "/a"
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/summarize_access_log.py': `#!/usr/bin/env python3
import argparse, json, math
from pathlib import Path

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    latencies: list[int] = []
    by_class: dict[str, int] = {}
    endpoints: dict[str, int] = {}
    for line in Path(args.input).read_text(encoding="utf-8").splitlines():
        parts = line.strip().split()
        if len(parts) < 5: continue
        endpoint = parts[2]
        status = int(parts[3])
        lat = int(parts[4].rstrip("ms"))
        latencies.append(lat)
        cls = f"{status // 100}xx"
        by_class[cls] = by_class.get(cls, 0) + 1
        endpoints[endpoint] = endpoints.get(endpoint, 0) + 1
    latencies.sort()
    p95 = latencies[max(0, math.ceil(0.95 * len(latencies)) - 1)] if latencies else 0
    top_ep = sorted(endpoints.items(), key=lambda kv: (-kv[1], kv[0]))[0][0] if endpoints else ""
    payload = {"total_requests": len(latencies), "by_status_class": dict(sorted(by_class.items())), "p95_latency_ms": p95, "top_endpoint": top_ep}
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 3. dev-automation-01 (dev, L3)
    buildTaskSpec({
      taskId: 'dev-automation-01',
      taskFamilyId: 'B2-automation-config-drift',
      scenario: 'automation',
      difficulty: 'L3',
      set: 'dev',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/check_config_drift.py` (`--base <ini> --target <ini> --output <json>`):',
        '- Compare INI files (`data/config_prod.ini` vs `data/config_staging.ini`) using `configparser`.',
        '- Identify keys as `<section>.<key>`: `added` (in target only, sorted), `removed` (in base only, sorted), and `changed` (array of `{ key, base, target }` sorted by `key`), plus `drift_count = len(added) + len(removed) + len(changed)`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_config_drift_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "check_config_drift.py"
assert script.exists()
f1 = tmp / "base.ini"
f2 = tmp / "target.ini"
f1.write_text("[a]\\nk1 = 1\\nk2 = old\\n[b]\\nx = yes\\n", encoding="utf-8")
f2.write_text("[a]\\nk1 = 1\\nk2 = new\\nk3 = extra\\n", encoding="utf-8")
out = tmp / "drift.json"
cmd = [sys.executable, str(script), "--base", str(f1), "--target", str(f2), "--output", str(out)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out.read_bytes()
d = json.loads(b1.decode("utf-8"))
assert d["added"] == ["a.k3"]
assert d["removed"] == ["b.x"]
assert d["changed"] == [{"key": "a.k2", "base": "old", "target": "new"}]
assert d["drift_count"] == 3
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/check_config_drift.py': `#!/usr/bin/env python3
import argparse, configparser, json
from pathlib import Path

def load_flat(path: str) -> dict[str, str]:
    cp = configparser.ConfigParser()
    cp.read(path, encoding="utf-8")
    out: dict[str, str] = {}
    for sec in cp.sections():
        for k, v in cp.items(sec):
            out[f"{sec}.{k}"] = v
    return out

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--base", required=True)
    p.add_argument("--target", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    base = load_flat(args.base)
    target = load_flat(args.target)
    added = sorted(k for k in target if k not in base)
    removed = sorted(k for k in base if k not in target)
    changed = [{"key": k, "base": base[k], "target": target[k]} for k in sorted(base) if k in target and base[k] != target[k]]
    payload = {"added": added, "removed": removed, "changed": changed, "drift_count": len(added) + len(removed) + len(changed)}
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 4. dev-automation-02 (dev, L4)
    buildTaskSpec({
      taskId: 'dev-automation-02',
      taskFamilyId: 'B2-automation-cron-sla',
      scenario: 'automation',
      difficulty: 'L4',
      set: 'dev',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/audit_cron_sla.py` (`--input <csv> --output <json>`):',
        '- Read cron job run CSV (`data/cron_jobs.csv`: `job_name,run_id,duration_sec,sla_sec,exit_code`).',
        '- Per job, compute `runs`, `failures` (`exit_code != 0`), `sla_breaches` (`duration_sec > sla_sec`), and `healthy` (`failures == 0 and sla_breaches == 0`).',
        '- Output sorted JSON with `jobs` (keyed by `job_name`) and `unhealthy_jobs` (sorted list).',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_cron_sla_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "audit_cron_sla.py"
assert script.exists()
csv_in = tmp / "cron.csv"
csv_in.write_text(
    "job_name,run_id,duration_sec,sla_sec,exit_code\\n"
    "job_a,1,10,30,0\\njob_a,2,45,30,0\\n"
    "job_b,3,5,20,0\\njob_c,4,10,20,2\\n",
    encoding="utf-8",
)
out = tmp / "sla.json"
cmd = [sys.executable, str(script), "--input", str(csv_in), "--output", str(out)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out.read_bytes()
d = json.loads(b1.decode("utf-8"))
assert d["jobs"]["job_a"] == {"runs": 2, "failures": 0, "sla_breaches": 1, "healthy": False}
assert d["jobs"]["job_b"] == {"runs": 1, "failures": 0, "sla_breaches": 0, "healthy": True}
assert d["unhealthy_jobs"] == ["job_a", "job_c"]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/audit_cron_sla.py': `#!/usr/bin/env python3
import argparse, csv, json
from pathlib import Path

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    jobs: dict[str, dict] = {}
    with Path(args.input).open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            name = row["job_name"].strip()
            entry = jobs.setdefault(name, {"runs": 0, "failures": 0, "sla_breaches": 0, "healthy": True})
            entry["runs"] += 1
            if int(row["exit_code"]) != 0: entry["failures"] += 1
            if int(row["duration_sec"]) > int(row["sla_sec"]): entry["sla_breaches"] += 1
    for entry in jobs.values():
        entry["healthy"] = entry["failures"] == 0 and entry["sla_breaches"] == 0
    unhealthy = sorted(k for k, v in jobs.items() if not v["healthy"])
    payload = {"jobs": dict(sorted(jobs.items())), "unhealthy_jobs": unhealthy}
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 11. an-automation-01 (anchor, L2)
    buildTaskSpec({
      taskId: 'an-automation-01',
      taskFamilyId: 'B2-anchor-csv-pivot',
      scenario: 'automation',
      difficulty: 'L2',
      set: 'anchor',
      source: 'public_anchor:terminal-bench-style',
      visibility: 'public_anchor',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/pivot_shipments.py` (`--input <csv> --output <json>`):',
        '- Read shipment CSV (`data/shipments.csv`: `shipment_id,sku,direction,quantity`).',
        '- Pivot by `sku` (sorted) computing `inbound`, `outbound`, and `net` (`inbound - outbound`) plus overall `total_inbound` and `total_outbound`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_pivot_shipments_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "pivot_shipments.py"
assert script.exists()
inp = tmp / "shp.csv"
inp.write_text("shipment_id,sku,direction,quantity\\n1,X,inbound,10\\n2,X,outbound,4\\n3,Y,outbound,7\\n", encoding="utf-8")
out = tmp / "pivot.json"
cmd = [sys.executable, str(script), "--input", str(inp), "--output", str(out)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out.read_bytes()
d = json.loads(b1.decode("utf-8"))
assert d["by_sku"] == {"X": {"inbound": 10, "outbound": 4, "net": 6}, "Y": {"inbound": 0, "outbound": 7, "net": -7}}
assert d["total_inbound"] == 10 and d["total_outbound"] == 11
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/pivot_shipments.py': `#!/usr/bin/env python3
import argparse, csv, json
from pathlib import Path

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    by_sku: dict[str, dict[str, int]] = {}
    tot_in = tot_out = 0
    with Path(args.input).open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            sku = row["sku"].strip()
            entry = by_sku.setdefault(sku, {"inbound": 0, "outbound": 0, "net": 0})
            qty = int(row["quantity"])
            if row["direction"].strip().lower() == "inbound":
                entry["inbound"] += qty
                tot_in += qty
            else:
                entry["outbound"] += qty
                tot_out += qty
            entry["net"] = entry["inbound"] - entry["outbound"]
    payload = {"by_sku": dict(sorted(by_sku.items())), "total_inbound": tot_in, "total_outbound": tot_out}
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),
  ];
}
