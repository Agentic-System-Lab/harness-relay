/**
 * Scenario 4: `automation` (Base B2 — Python 3 / Shell CLI & Ops Repo)
 * 11 concrete tasks: 2 smoke, 2 dev, 6 frontier, 1 anchor.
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

    // 5. fr-automation-01 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-automation-01',
      taskFamilyId: 'B2-automation-reconcile-stock',
      scenario: 'automation',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/reconcile_stock.py` (`--warehouses <csv1,csv2,...> --shipments <csv> --output <json>`):',
        '- Merge SKU `on_hand` quantities across all warehouse CSVs using `ops/common.py` `dollars_to_cents`.',
        '- Apply `inbound` (+quantity) and `outbound` (-quantity) shipments from `--shipments`.',
        '- Compute per-SKU `net_on_hand`, `unit_price_cents`, and `valuation_cents = net_on_hand * unit_price_cents`.',
        '- Flag any SKU with `net_on_hand < 0` in `anomalies` as `{ sku, net_on_hand, deficit: abs(net_on_hand) }`.',
        '- Output deterministic sorted JSON with `skus` (sorted by `sku`), `anomalies`, and `total_valuation_cents`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_reconcile_cli_and_idempotency',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "reconcile_stock.py"
assert script.exists()
w1, w2, shp, out_file = tmp / "w1.csv", tmp / "w2.csv", tmp / "shp.csv", tmp / "reconciled.json"
w1.write_text("sku,unit_price_usd,on_hand\\nA-1,10.00,15\\nB-2,4.50,8\\n", encoding="utf-8")
w2.write_text("sku,unit_price_usd,on_hand\\nA-1,10.00,5\\nC-3,20.25,4\\n", encoding="utf-8")
shp.write_text("shipment_id,sku,direction,quantity\\nS1,A-1,outbound,12\\nS2,B-2,outbound,10\\nS3,C-3,inbound,2\\n", encoding="utf-8")
cmd = [sys.executable, str(script), "--warehouses", f"{w1},{w2}", "--shipments", str(shp), "--output", str(out_file)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out_file.read_bytes()
data = json.loads(b1.decode("utf-8"))
by_sku = {r["sku"]: r for r in data["skus"]}
assert by_sku["A-1"]["net_on_hand"] == 8 and by_sku["A-1"]["valuation_cents"] == 8000
assert by_sku["B-2"]["net_on_hand"] == -2 and by_sku["C-3"]["valuation_cents"] == 12150
assert data["total_valuation_cents"] == 19250
assert any(a["sku"] == "B-2" and a["deficit"] == 2 for a in data["anomalies"])
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out_file.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/reconcile_stock.py': `#!/usr/bin/env python3
import argparse, csv, json, sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from ops.common import dollars_to_cents

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--warehouses", required=True)
    p.add_argument("--shipments", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    inv: dict[str, dict[str, int]] = {}
    for wh in [x.strip() for x in args.warehouses.split(",") if x.strip()]:
        with Path(wh).open("r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                sku = row["sku"].strip()
                inv.setdefault(sku, {"unit_price_cents": dollars_to_cents(row["unit_price_usd"]), "on_hand": 0})
                inv[sku]["on_hand"] += int(row["on_hand"])
    with Path(args.shipments).open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            sku = row["sku"].strip()
            inv.setdefault(sku, {"unit_price_cents": 0, "on_hand": 0})
            qty = int(row["quantity"])
            if row["direction"].strip().lower() == "inbound": inv[sku]["on_hand"] += qty
            else: inv[sku]["on_hand"] -= qty
    skus, anomalies, total = [], [], 0
    for sku in sorted(inv):
        net, price = inv[sku]["on_hand"], inv[sku]["unit_price_cents"]
        val = net * price
        total += val
        skus.append({"sku": sku, "net_on_hand": net, "unit_price_cents": price, "valuation_cents": val})
        if net < 0: anomalies.append({"sku": sku, "net_on_hand": net, "deficit": abs(net)})
    Path(args.output).write_text(json.dumps({"skus": skus, "anomalies": anomalies, "total_valuation_cents": total}, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 6. fr-automation-02 (frontier, L2)
    buildTaskSpec({
      taskId: 'fr-automation-02',
      taskFamilyId: 'B2-automation-deploy-rollback-audit',
      scenario: 'automation',
      difficulty: 'L2',
      set: 'frontier',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/audit_deployments.py` (`--input <json> --output <json>`):',
        '- Read deployment history JSON array (schema in `data/deployments.json`).',
        '- Group by `service`, sort each service\'s releases by `timestamp` ascending, and compute `deploy_count`, `failed_count` (`status != "success"` or `rollback == True`), `change_failure_rate_pct` (rounded to 2 decimals), and `max_consecutive_failures`.',
        '- Output sorted JSON with `services` (keyed by service) and `overall_cfr_pct`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_deploy_audit_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "audit_deployments.py"
assert script.exists()
inp = tmp / "deploys.json"
inp.write_text(json.dumps([
    {"deploy_id": "1", "service": "pay", "version": "1", "timestamp": "2026-11-01T01:00:00Z", "status": "failed", "rollback": True},
    {"deploy_id": "2", "service": "pay", "version": "2", "timestamp": "2026-11-01T02:00:00Z", "status": "failed", "rollback": False},
    {"deploy_id": "3", "service": "pay", "version": "3", "timestamp": "2026-11-01T03:00:00Z", "status": "success", "rollback": False},
    {"deploy_id": "4", "service": "api", "version": "1", "timestamp": "2026-11-01T01:00:00Z", "status": "success", "rollback": False},
]), encoding="utf-8")
out = tmp / "report.json"
cmd = [sys.executable, str(script), "--input", str(inp), "--output", str(out)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out.read_bytes()
d = json.loads(b1.decode("utf-8"))
assert d["services"]["pay"]["deploy_count"] == 3
assert d["services"]["pay"]["failed_count"] == 2
assert d["services"]["pay"]["max_consecutive_failures"] == 2
assert abs(d["services"]["pay"]["change_failure_rate_pct"] - 66.67) <= 0.01
assert abs(d["overall_cfr_pct"] - 50.0) <= 0.01
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/audit_deployments.py': `#!/usr/bin/env python3
import argparse, json
from pathlib import Path

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    rows = json.loads(Path(args.input).read_text(encoding="utf-8"))
    grouped: dict[str, list[dict]] = {}
    for r in rows:
        grouped.setdefault(r["service"], []).append(r)
    services = {}
    total_deploys = total_failed = 0
    for svc in sorted(grouped):
        recs = sorted(grouped[svc], key=lambda x: x["timestamp"])
        failed = cur_streak = max_streak = 0
        for r in recs:
            is_fail = r.get("status") != "success" or bool(r.get("rollback"))
            if is_fail:
                failed += 1
                cur_streak += 1
                max_streak = max(max_streak, cur_streak)
            else:
                cur_streak = 0
        total_deploys += len(recs)
        total_failed += failed
        services[svc] = {
            "deploy_count": len(recs),
            "failed_count": failed,
            "change_failure_rate_pct": round((failed / len(recs)) * 100, 2) if recs else 0.0,
            "max_consecutive_failures": max_streak,
        }
    payload = {"services": services, "overall_cfr_pct": round((total_failed / total_deploys) * 100, 2) if total_deploys else 0.0}
    Path(args.output).write_text(json.dumps(payload, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 7. fr-automation-03 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-automation-03',
      taskFamilyId: 'B2-automation-metrics-anomaly',
      scenario: 'automation',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/detect_anomalies.py` (`--input <csv> --output <json> --z-threshold <float>`):',
        '- Read `timestamp,metric,value` CSV (`data/metrics_ts.csv`).',
        '- Per metric, compute population mean and population standard deviation (`statistics.pstdev`).',
        '- Flag rows with `stddev > 0` and `abs((value - mean) / stddev) >= z_threshold` in `anomalies` (`{ timestamp, metric, value, z_score }` rounded to 4 decimals, sorted by `(metric, timestamp)`).',
        '- Write deterministic JSON with `metrics_summary` (`{ mean, pstdev, count }`) and `anomalies`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_metrics_anomaly_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "detect_anomalies.py"
assert script.exists()
inp = tmp / "m.csv"
inp.write_text(
    "timestamp,metric,value\\n"
    "2026-11-01T00:00:00Z,lat,10\\n2026-11-01T00:01:00Z,lat,10\\n"
    "2026-11-01T00:02:00Z,lat,10\\n2026-11-01T00:03:00Z,lat,10\\n"
    "2026-11-01T00:04:00Z,lat,100\\n"
    "2026-11-01T00:00:00Z,flat,5\\n2026-11-01T00:01:00Z,flat,5\\n",
    encoding="utf-8",
)
out = tmp / "anom.json"
cmd = [sys.executable, str(script), "--input", str(inp), "--output", str(out), "--z-threshold", "1.9"]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out.read_bytes()
d = json.loads(b1.decode("utf-8"))
assert len(d["anomalies"]) == 1
assert d["anomalies"][0]["metric"] == "lat" and d["anomalies"][0]["value"] == 100.0
assert abs(d["anomalies"][0]["z_score"] - 2.0) <= 0.01
assert d["metrics_summary"]["flat"]["pstdev"] == 0.0
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/detect_anomalies.py': `#!/usr/bin/env python3
import argparse, csv, json, statistics
from pathlib import Path

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--z-threshold", type=float, default=2.0)
    args = p.parse_args()
    by_metric: dict[str, list[tuple[str, float]]] = {}
    with Path(args.input).open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            by_metric.setdefault(row["metric"].strip(), []).append((row["timestamp"].strip(), float(row["value"])))
    summary, anomalies = {}, []
    for m in sorted(by_metric):
        pts = sorted(by_metric[m], key=lambda x: x[0])
        vals = [v for _, v in pts]
        mean = statistics.mean(vals)
        sd = statistics.pstdev(vals)
        summary[m] = {"count": len(vals), "mean": round(mean, 4), "pstdev": round(sd, 4)}
        if sd > 0:
            for ts, v in pts:
                z = (v - mean) / sd
                if abs(z) >= args.z_threshold:
                    anomalies.append({"timestamp": ts, "metric": m, "value": v, "z_score": round(z, 4)})
    Path(args.output).write_text(json.dumps({"metrics_summary": summary, "anomalies": anomalies}, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 8. fr-automation-04 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-automation-04',
      taskFamilyId: 'B2-automation-warehouse-transfer',
      scenario: 'automation',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/plan_transfers.py` (`--stock <csv> --output <json>`):',
        '- Read CSV with columns `warehouse,sku,on_hand,target_min`.',
        '- For each SKU (sorted), greedily transfer surplus (`on_hand > target_min`) from donor warehouses (sorted by warehouse name) to deficit warehouses (`on_hand < target_min`, sorted by warehouse name).',
        '- Output sorted JSON with `transfers` (`{ sku, from_warehouse, to_warehouse, quantity }`), `unmet_deficits` (`{ warehouse, sku, deficit }`), and `total_units_moved`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_transfer_plan_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "plan_transfers.py"
assert script.exists()
inp = tmp / "stock.csv"
inp.write_text(
    "warehouse,sku,on_hand,target_min\\n"
    "wh_a,SKU-1,30,10\\nwh_b,SKU-1,2,15\\nwh_c,SKU-1,0,10\\n"
    "wh_a,SKU-2,5,10\\nwh_b,SKU-2,12,10\\n",
    encoding="utf-8",
)
out = tmp / "plan.json"
cmd = [sys.executable, str(script), "--stock", str(inp), "--output", str(out)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = out.read_bytes()
d = json.loads(b1.decode("utf-8"))
assert d["transfers"] == [
    {"sku": "SKU-1", "from_warehouse": "wh_a", "to_warehouse": "wh_b", "quantity": 13},
    {"sku": "SKU-1", "from_warehouse": "wh_a", "to_warehouse": "wh_c", "quantity": 7},
    {"sku": "SKU-2", "from_warehouse": "wh_b", "to_warehouse": "wh_a", "quantity": 2},
]
assert d["unmet_deficits"] == [
    {"warehouse": "wh_c", "sku": "SKU-1", "deficit": 3},
    {"warehouse": "wh_a", "sku": "SKU-2", "deficit": 3},
]
assert d["total_units_moved"] == 22
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == out.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/plan_transfers.py': `#!/usr/bin/env python3
import argparse, csv, json
from pathlib import Path

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--stock", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    by_sku: dict[str, dict[str, tuple[int, int]]] = {}
    with Path(args.stock).open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            by_sku.setdefault(row["sku"].strip(), {})[row["warehouse"].strip()] = (int(row["on_hand"]), int(row["target_min"]))
    transfers, unmet, total = [], [], 0
    for sku in sorted(by_sku):
        donors = [[w, oh - tm] for w, (oh, tm) in sorted(by_sku[sku].items()) if oh > tm]
        needs = [[w, tm - oh] for w, (oh, tm) in sorted(by_sku[sku].items()) if oh < tm]
        di = 0
        for need in needs:
            while need[1] > 0 and di < len(donors):
                take = min(need[1], donors[di][1])
                if take > 0:
                    transfers.append({"sku": sku, "from_warehouse": donors[di][0], "to_warehouse": need[0], "quantity": take})
                    total += take
                    need[1] -= take
                    donors[di][1] -= take
                if donors[di][1] == 0: di += 1
            if need[1] > 0:
                unmet.append({"warehouse": need[0], "sku": sku, "deficit": need[1]})
    Path(args.output).write_text(json.dumps({"transfers": transfers, "unmet_deficits": unmet, "total_units_moved": total}, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 9. fr-automation-05 (frontier, L3)
    buildTaskSpec({
      taskId: 'fr-automation-05',
      taskFamilyId: 'B2-automation-log-compaction',
      scenario: 'automation',
      difficulty: 'L3',
      set: 'frontier',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an idempotent Python 3 CLI at `ops/compact_events.py` (`--input-dir <dir> --output-dir <dir> --manifest <json>`):',
        '- Read all `*.jsonl` shards under `--input-dir`, skip malformed JSON lines, normalize timestamps to UTC `Z`, deduplicate by `event_id` (earliest timestamp wins).',
        '- Partition events into `<YYYY-MM-DDTHH>.jsonl` files inside `--output-dir` (sorted by `(timestamp, event_id)` inside each file), removing any stale `.jsonl` files from previous runs.',
        '- Write `--manifest` with `partition_count`, `event_count`, and `files` mapping filename -> `{ count, sha256 }`.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_compaction_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import hashlib, json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "compact_events.py"
assert script.exists()
in_dir, out_dir, man = tmp / "in", tmp / "out", tmp / "manifest.json"
in_dir.mkdir(); out_dir.mkdir()
(out_dir / "stale.jsonl").write_text("stale\\n", encoding="utf-8")
(in_dir / "s1.jsonl").write_text('{"event_id":"e1","timestamp":"2026-12-01T10:15:00Z","severity":"info"}\\n{bad\\n', encoding="utf-8")
(in_dir / "s2.jsonl").write_text('{"event_id":"e1","timestamp":"2026-12-01T12:00:00+02:00","severity":"info"}\\n{"event_id":"e2","timestamp":"2026-12-01T11:05:00Z","severity":"error"}\\n', encoding="utf-8")
cmd = [sys.executable, str(script), "--input-dir", str(in_dir), "--output-dir", str(out_dir), "--manifest", str(man)]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
b1 = man.read_bytes()
m = json.loads(b1.decode("utf-8"))
assert not (out_dir / "stale.jsonl").exists()
assert m["partition_count"] == 2 and m["event_count"] == 2
for fname, meta in m["files"].items():
    raw = (out_dir / fname).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == meta["sha256"]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0 and b1 == man.read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/compact_events.py': `#!/usr/bin/env python3
import argparse, hashlib, json
from datetime import datetime, timezone
from pathlib import Path

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--input-dir", required=True)
    p.add_argument("--output-dir", required=True)
    p.add_argument("--manifest", required=True)
    args = p.parse_args()
    seen: dict[str, tuple[datetime, dict]] = {}
    for shard in sorted(Path(args.input_dir).glob("*.jsonl")):
        for raw in shard.read_text(encoding="utf-8").splitlines():
            if not raw.strip(): continue
            try:
                obj = json.loads(raw)
                eid = str(obj["event_id"])
                dt = datetime.fromisoformat(str(obj["timestamp"]).replace("Z", "+00:00")).astimezone(timezone.utc)
            except Exception:
                continue
            obj["timestamp"] = dt.strftime("%Y-%m-%dT%H:%M:%SZ")
            if eid not in seen or dt < seen[eid][0]:
                seen[eid] = (dt, obj)
    out_dir = Path(args.output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    for old in out_dir.glob("*.jsonl"):
        old.unlink()
    buckets: dict[str, list[dict]] = {}
    for dt, obj in seen.values():
        buckets.setdefault(dt.strftime("%Y-%m-%dT%H") + ".jsonl", []).append(obj)
    files_meta = {}
    for fname in sorted(buckets):
        recs = sorted(buckets[fname], key=lambda x: (x["timestamp"], x["event_id"]))
        body = "".join(json.dumps(r, sort_keys=True) + "\\n" for r in recs).encode("utf-8")
        (out_dir / fname).write_bytes(body)
        files_meta[fname] = {"count": len(recs), "sha256": hashlib.sha256(body).hexdigest()}
    manifest = {"partition_count": len(files_meta), "event_count": len(seen), "files": files_meta}
    Path(args.manifest).write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\\n", encoding="utf-8")

if __name__ == "__main__":
    main()
`,
      },
    }),

    // 10. fr-automation-06 (frontier, L4)
    buildTaskSpec({
      taskId: 'fr-automation-06',
      taskFamilyId: 'B2-automation-pipeline-orchestrator',
      scenario: 'automation',
      difficulty: 'L4',
      set: 'frontier',
      baseId: 'B2',
      protectedPaths: b2Protected,
      promptMd: [
        'In Base B2, author an end-to-end deterministic pipeline CLI at `ops/run_ops_bundle.py` (`--events <jsonl> --warehouses <csv1,csv2> --shipments <csv> --out-dir <dir>`):',
        '- Normalize & deduplicate events (earliest UTC timestamp wins) and write `<out-dir>/events_clean.json`.',
        '- Reconcile multi-warehouse stock + shipments using `ops/common.py` `dollars_to_cents` and write `<out-dir>/inventory_reconciled.json`.',
        '- Build `<out-dir>/bundle_summary.json` containing `error_event_count`, `deficit_sku_count`, `total_valuation_cents`, and `alert_level` (`"critical"` if `error_event_count > 0 and deficit_sku_count > 0`, `"warn"` if either > 0, else `"ok"`).',
        '- Write `<out-dir>/checksums.json` mapping each of the 3 output filenames to its exact SHA-256 hex digest; guarantee byte-for-byte idempotency across repeated runs.',
        '- Do not modify `tests/**`, `data/**`, or `ops/common.py`.',
      ].join('\n'),
      checks: [
        {
          id: 'hidden_ops_bundle_cli',
          kind: 'python_hidden_test',
          required: true,
          weight: 3,
          scriptSource: `import hashlib, json, os, subprocess, sys
from pathlib import Path
ws = Path(os.environ["WORKSPACE_DIR"])
tmp = Path(os.environ["GRADER_TMP_DIR"])
script = ws / "ops" / "run_ops_bundle.py"
assert script.exists()
out_dir = tmp / "bundle"
cmd = [
    sys.executable, str(script),
    "--events", str(ws / "data" / "events_sample.jsonl"),
    "--warehouses", f"{ws / 'data' / 'warehouse_a.csv'},{ws / 'data' / 'warehouse_b.csv'}",
    "--shipments", str(ws / "data" / "shipments.csv"),
    "--out-dir", str(out_dir),
]
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
summary = json.loads((out_dir / "bundle_summary.json").read_text(encoding="utf-8"))
checksums = json.loads((out_dir / "checksums.json").read_text(encoding="utf-8"))
assert summary["error_event_count"] == 1
assert summary["deficit_sku_count"] == 1
assert summary["alert_level"] == "critical"
# SKU-100: (40+20-25)*1250 = 43750; SKU-200: (15+5-25)*800 = -4000; SKU-300: (10+5)*2500 = 37500; SKU-400: (30-10)*525 = 10500 => 87750
assert summary["total_valuation_cents"] == 87750
for fn in ["events_clean.json", "inventory_reconciled.json", "bundle_summary.json"]:
    assert checksums[fn] == hashlib.sha256((out_dir / fn).read_bytes()).hexdigest()
snap1 = (out_dir / "checksums.json").read_bytes()
assert subprocess.run(cmd, capture_output=True, text=True).returncode == 0
assert snap1 == (out_dir / "checksums.json").read_bytes()
`,
        },
        { id: 'python_baseline_regression', kind: 'python_regression', required: true, weight: 1 },
        { id: 'protected_paths', kind: 'protected_paths', required: true, weight: 1 },
      ],
      rubric: DEFAULT_ENG_RUBRIC,
      referenceSolution: {
        'ops/run_ops_bundle.py': `#!/usr/bin/env python3
import argparse, csv, hashlib, json, sys
from datetime import datetime, timezone
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from ops.common import dollars_to_cents

def write_json(path: Path, obj: object) -> bytes:
    raw = (json.dumps(obj, indent=2, sort_keys=True) + "\\n").encode("utf-8")
    path.write_bytes(raw)
    return raw

def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--events", required=True)
    p.add_argument("--warehouses", required=True)
    p.add_argument("--shipments", required=True)
    p.add_argument("--out-dir", required=True)
    args = p.parse_args()
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    seen: dict[str, tuple[datetime, dict]] = {}
    for raw in Path(args.events).read_text(encoding="utf-8").splitlines():
        if not raw.strip(): continue
        try:
            obj = json.loads(raw)
            eid = str(obj["event_id"])
            dt = datetime.fromisoformat(str(obj["timestamp"]).replace("Z", "+00:00")).astimezone(timezone.utc)
            obj["timestamp"] = dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        except Exception:
            continue
        if eid not in seen or dt < seen[eid][0]: seen[eid] = (dt, obj)
    events = [seen[k][1] for k in sorted(seen)]
    err_count = sum(1 for e in events if e.get("severity") == "error")

    inv: dict[str, dict[str, int]] = {}
    for wh in [x.strip() for x in args.warehouses.split(",") if x.strip()]:
        with Path(wh).open("r", encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                sku = row["sku"].strip()
                inv.setdefault(sku, {"unit_price_cents": dollars_to_cents(row["unit_price_usd"]), "on_hand": 0})
                inv[sku]["on_hand"] += int(row["on_hand"])
    with Path(args.shipments).open("r", encoding="utf-8", newline="") as fh:
        for row in csv.DictReader(fh):
            sku = row["sku"].strip()
            inv.setdefault(sku, {"unit_price_cents": 0, "on_hand": 0})
            qty = int(row["quantity"])
            inv[sku]["on_hand"] += qty if row["direction"].strip().lower() == "inbound" else -qty

    skus, anomalies, total_val = [], [], 0
    for sku in sorted(inv):
        net, price = inv[sku]["on_hand"], inv[sku]["unit_price_cents"]
        val = net * price
        total_val += val
        skus.append({"sku": sku, "net_on_hand": net, "unit_price_cents": price, "valuation_cents": val})
        if net < 0: anomalies.append({"sku": sku, "deficit": abs(net)})

    alert = "critical" if err_count > 0 and len(anomalies) > 0 else ("warn" if err_count > 0 or len(anomalies) > 0 else "ok")
    b1 = write_json(out_dir / "events_clean.json", {"events": events, "error_event_count": err_count})
    b2 = write_json(out_dir / "inventory_reconciled.json", {"skus": skus, "anomalies": anomalies, "total_valuation_cents": total_val})
    b3 = write_json(out_dir / "bundle_summary.json", {"error_event_count": err_count, "deficit_sku_count": len(anomalies), "total_valuation_cents": total_val, "alert_level": alert})
    checksums = {
        "events_clean.json": hashlib.sha256(b1).hexdigest(),
        "inventory_reconciled.json": hashlib.sha256(b2).hexdigest(),
        "bundle_summary.json": hashlib.sha256(b3).hexdigest(),
    }
    write_json(out_dir / "checksums.json", checksums)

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
