"""Print the EXPECTED / LONG literals for tests/sessionHealth.test.mjs from
py-expected.py's JSON output (py-expected.json, py-long.json, py-stalled.json
in the current directory). The literals are printed, not typed."""
import json
MEMBERS = ["edit_revisits", "repeated_identical_error", "edit_test_edit_cycles",
           "identical_command_rerun", "hardcode_to_pass", "edit_then_revert",
           "abandoned_edits", "tool_entropy", "tokens_per_turn", "cache_hit_rate",
           "compaction_frequency", "max_tokens_truncation", "failed_tool_rate",
           "iterations_per_turn", "prompt_health"]
def num(x):
    return "null" if x is None else repr(float(x)).rstrip("0").rstrip(".") if isinstance(x, float) else str(x)
def probes(p):
    return "{ " + ", ".join(f"{m}: {num(p[m]['score']) if p[m]['available'] else 'null'}" for m in MEMBERS) + " }"
def axes(a):
    return "{ " + ", ".join(f"{k}: {num(a[k])}" for k in ("stuck", "efficiency", "execution", "human")) + " }"
d = json.load(open("py-expected.json"))
print("const EXPECTED = {")
for name, e in d.items():
    if not e["full"]:
        continue
    f = e["full"]
    pre = ", ".join(num(p["composite"]) for p in e["prefixes"])
    print(f"  '{name}': {{")
    print(f"    score: {num(f['composite'])}, verdict: {json.dumps(f['verdict'], ensure_ascii=False)},")
    print(f"    axes: {axes(f['axes'])},")
    print(f"    probes: {probes(f['probes'])},")
    print(f"    prefixes: [{pre}],")
    print(f"    unpatched: {num(e['raw']['composite'])},")
    print("  },")
print("};")
L = json.load(open("py-long.json"))
print("const LONG = {")
for name, e in L.items():
    pre = ", ".join(f"[{p['k']}, {num(p['composite'])}]" for p in e["prefixes"])
    print(f"  '{name}': {{ score: {num(e['full']['composite'])}, axes: {axes(e['full']['axes'])},")
    print(f"    probes: {probes(e['full']['probes'])},")
    print(f"    prefixes: [{pre}] }},")
print("};")
S = json.load(open("py-stalled.json"))
for name, e in S.items():
    f = e["full"]
    print(f"// {name}: score {num(f['composite'])} axes {axes(f['axes'])} S2 value {f['probes']['edit_test_edit_cycles']['value']} probes {probes(f['probes'])}")
