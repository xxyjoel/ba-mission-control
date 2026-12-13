#!/usr/bin/env python3
"""Score each fixture (and every prefix of it) with the Python session-health engine.

Used to record the expected numbers in tests/sessionHealth.test.mjs. For each run:
  * a fresh temp dir (not a git repo, no .project-health/) is the cwd and root;
  * user records are LIFTED: message.content is copied to a top-level `content`
    (Python's adapter reads only the top-level key) unless --raw;
  * every relative Edit/Write file_path is created in the temp dir, so S8's
    os.path.exists check sees the edited files (the JS engine assumes they exist);
  * the engine runs as `session_health.py . --transcript t.jsonl --json --no-save --no-run`.
Prints JSON: {fixture: {"full": run, "raw": run, "prefixes": [run, ...]}}.
"""
import json
import os
import subprocess
import sys
import tempfile

# Path to session-benchmarking's core/session_health.py, from the environment.
ENGINE = os.environ.get("SB_ENGINE", "")
if not ENGINE or not os.path.isfile(ENGINE):
    sys.exit("set SB_ENGINE to the path of session-benchmarking's core/session_health.py")
MEMBERS = ["edit_revisits", "repeated_identical_error", "edit_test_edit_cycles",
           "identical_command_rerun", "hardcode_to_pass", "edit_then_revert",
           "abandoned_edits", "tool_entropy", "tokens_per_turn", "cache_hit_rate",
           "compaction_frequency", "max_tokens_truncation", "failed_tool_rate",
           "iterations_per_turn", "prompt_health"]
ROLLUPS = ["stuck_group", "efficiency_group", "execution_group", "human_group"]


def lift(rec):
    if rec.get("type") == "user" and "content" not in rec:
        msg = rec.get("message")
        if isinstance(msg, dict) and "content" in msg:
            rec = dict(rec)
            rec["content"] = msg["content"]
    return rec


def edited_paths(recs):
    out = set()
    for r in recs:
        if r.get("type") != "assistant":
            continue
        for b in (r.get("message") or {}).get("content") or []:
            if isinstance(b, dict) and b.get("type") == "tool_use" and b.get("name") in ("Edit", "Write"):
                p = (b.get("input") or {}).get("file_path")
                if p and not os.path.isabs(p):
                    out.add(p)
    return out


def run(lines, raw=False):
    recs = [json.loads(l) for l in lines]
    with tempfile.TemporaryDirectory(prefix="ph-") as d:
        for p in edited_paths(recs):
            full = os.path.join(d, p)
            os.makedirs(os.path.dirname(full), exist_ok=True)
            open(full, "w").close()
        t = os.path.join(d, "t.jsonl")
        with open(t, "w") as fh:
            for r in recs:
                fh.write(json.dumps(r if raw else lift(r)) + "\n")
        p = subprocess.run([sys.executable, ENGINE, ".", "--transcript", "t.jsonl", "--json",
                            "--no-save", "--no-run"], cwd=d, capture_output=True, text=True)
        rep = json.loads(p.stdout)
        probes = rep["probes"]
        has_axis = any(n in probes for n in ROLLUPS)
        return {
            "n": len(recs),
            "composite": rep["composite"] if has_axis else None,
            "verdict": rep["verdict"] if has_axis else None,
            "axes": {n.split("_")[0]: (probes[n]["score"] if n in probes else None) for n in ROLLUPS},
            "probes": {m: ({"available": probes[m]["available"], "score": probes[m]["score"],
                            "value": probes[m]["value"], "detail": probes[m]["detail"]}
                           if m in probes else None) for m in MEMBERS},
        }


def main():
    stride = 1
    args = sys.argv[1:]
    if args and args[0].startswith("--stride="):
        stride = int(args.pop(0).split("=")[1])
    fdir = args[0]
    names = args[1:] or sorted(f for f in os.listdir(fdir) if f.endswith(".jsonl"))
    out = {}
    for name in names:
        with open(os.path.join(fdir, name)) as fh:
            lines = [l for l in fh.read().splitlines() if l.strip()]
        if not lines:
            out[name] = {"full": None, "raw": None, "prefixes": []}
            continue
        out[name] = {
            "full": run(lines),
            "raw": run(lines, raw=True),
            "prefixes": ([run(lines[:k]) for k in range(1, len(lines) + 1)] if stride == 1
                         else [dict(run(lines[:k]), k=k) for k in sorted(set(list(range(stride, len(lines) + 1, stride)) + [len(lines)]))]),
        }
        print(name, out[name]["full"]["composite"], file=sys.stderr)
    json.dump(out, sys.stdout, indent=1)


if __name__ == "__main__":
    main()
