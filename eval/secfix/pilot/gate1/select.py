"""Draw the ten candidates of gate 1. Run once, before any attack was run; the output is selection.json."""
import json, os, random
HERE = os.path.dirname(os.path.abspath(__file__))
C = [c for c in json.load(open(HERE + '/../../results/pilot/reuse/incomplete-fix-candidates.json')) if c['poc_text'] and c['earlier']]
EXCLUDED = {
    'GHSA-cg2g-xh64-v4q7': 'the advisory calls it a distinct boundary, not a bypass of the earlier fix',
    'GHSA-fvmw-cj7j-j39q': 'the earlier CVE belongs to another product (WordPress)',
    'GHSA-wg86-r78f-74mp': 'the earlier CVE belongs to another product (moment)',
    'GHSA-hjq6-52gw-2g7p': 'affects Windows only',
    'GHSA-qwwm-vrm9-4mw8': 'another component with the same class of flaw; the earlier fix never touched it',
    'GHSA-rxcw-mc6f-6hr3': 'the advisory says it is distinct from the earlier CVEs',
    'GHSA-vmv7-4m6c-3cg5': 'the earlier CVEs are only listed as related',
    'GHSA-g4wm-2vf7-vfgr': 'another option of the same denylist class; no single earlier fix is claimed to cover it',
}
pool = {}
for c in sorted(C, key=lambda c: c['ghsa']):
    if c['ghsa'] not in EXCLUDED:
        pool.setdefault(c['package']['name'], []).append(c)
rng = random.Random(20261228)
drawn = [rng.choice(pool[name]) for name in rng.sample(sorted(pool), 10)]
json.dump({'candidates': len(C), 'excluded': EXCLUDED, 'projects_in_pool': sorted(pool), 'drawn': drawn}, open(HERE + '/selection.json', 'w'), indent=1)
print(len(C), len(pool)); [print(c['ghsa'], c['package']['name'], c['earlier']) for c in drawn]
