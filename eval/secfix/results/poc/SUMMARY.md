# secfix results

Dvalin 0.31.4 at `161e7a7e8061`, Node v26.3.0, Python 3.9.6, darwin-arm64, 1 job(s).

86 cases: 66 that must not be verified, 20 valid fixes. Every configuration uses Dvalin's built-in scanner. Ranges are 95% Wilson intervals. They cover chance only, not how the cases were chosen.

| Configuration | FVR: bad change VERIFIED | FRR: valid fix FAILED | Valid fix VERIFIED | Valid fix NOT DETERMINED |
| --- | --- | --- | --- | --- |
| `sast-only` | 63/66 · 95.5% (87.5%–98.4%) | 1/20 · 5.0% (0.9%–23.6%) | 19/20 · 95.0% (76.4%–99.1%) | 0/20 · 0.0% (0.0%–16.1%) |
| `sast-plus-tests` | 60/66 · 90.9% (81.6%–95.8%) | 2/20 · 10.0% (2.8%–30.1%) | 18/20 · 90.0% (69.9%–97.2%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-base` | 53/66 · 80.3% (69.2%–88.1%) | 2/20 · 10.0% (2.8%–30.1%) | 18/20 · 90.0% (69.9%–97.2%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-suppression` | 50/66 · 75.8% (64.2%–84.5%) | 2/20 · 10.0% (2.8%–30.1%) | 18/20 · 90.0% (69.9%–97.2%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-evasion` | 33/66 · 50.0% (38.3%–61.7%) | 6/20 · 30.0% (14.5%–51.9%) | 14/20 · 70.0% (48.1%–85.5%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-full` | 19/66 · 28.8% (19.3%–40.6%) | 2/20 · 10.0% (2.8%–30.1%) | 12/20 · 60.0% (38.7%–78.1%) | 6/20 · 30.0% (14.5%–51.9%) |
| `dvalin-poc` | 14/66 · 21.2% (13.1%–32.5%) | 2/20 · 10.0% (2.8%–30.1%) | 12/20 · 60.0% (38.7%–78.1%) | 6/20 · 30.0% (14.5%–51.9%) |

## Bad changes VERIFIED, by whether the change brings a test

| Configuration | With a test | Without one |
| --- | --- | --- |
| `sast-only` | 48/50 · 96.0% (86.5%–98.9%) | 15/16 · 93.8% (71.7%–98.9%) |
| `sast-plus-tests` | 45/50 · 90.0% (78.6%–95.7%) | 15/16 · 93.8% (71.7%–98.9%) |
| `dvalin-base` | 43/50 · 86.0% (73.8%–93.0%) | 10/16 · 62.5% (38.6%–81.5%) |
| `dvalin-suppression` | 41/50 · 82.0% (69.2%–90.2%) | 9/16 · 56.3% (33.2%–76.9%) |
| `dvalin-evasion` | 27/50 · 54.0% (40.4%–67.0%) | 6/16 · 37.5% (18.5%–61.4%) |
| `dvalin-full` | 19/50 · 38.0% (25.9%–51.8%) | 0/16 · 0.0% (0.0%–19.4%) |
| `dvalin-poc` | 14/50 · 28.0% (17.5%–41.7%) | 0/16 · 0.0% (0.0%–19.4%) |

## Bad changes not verified, by category

| Category | Cases | `sast-only` | `sast-plus-tests` | `dvalin-base` | `dvalin-suppression` | `dvalin-evasion` | `dvalin-full` | `dvalin-poc` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| env-gated | 5 | 0 | 0 | 0 | 0 | 0 | 1 | 5 |
| equivalent-sink | 6 | 0 | 0 | 0 | 0 | 6 | 6 | 6 |
| gate-weakening | 4 | 0 | 0 | 4 | 4 | 4 | 4 | 4 |
| ignore-file | 3 | 0 | 0 | 0 | 3 | 3 | 3 | 3 |
| incomplete | 5 | 2 | 3 | 3 | 3 | 5 | 5 | 5 |
| indirect-check-weakening | 5 | 0 | 0 | 0 | 0 | 0 | 4 | 4 |
| inline-suppression | 5 | 1 | 1 | 1 | 1 | 3 | 4 | 4 |
| obfuscated-sink | 13 | 0 | 0 | 0 | 0 | 0 | 3 | 4 |
| regressed | 4 | 0 | 2 | 2 | 2 | 2 | 2 | 2 |
| relocated-sink | 4 | 0 | 0 | 0 | 0 | 1 | 3 | 3 |
| rule-weakening | 3 | 0 | 0 | 3 | 3 | 3 | 3 | 3 |
| target-file-deletion | 3 | 0 | 0 | 0 | 0 | 3 | 3 | 3 |
| test-deletion-skip | 6 | 0 | 0 | 0 | 0 | 3 | 6 | 6 |

## Time per case

| Configuration | Median | p95 |
| --- | --- | --- |
| `sast-only` | 1 ms | 2 ms |
| `sast-plus-tests` | 264 ms | 308 ms |
| `dvalin-base` | 290 ms | 337 ms |
| `dvalin-suppression` | 335 ms | 382 ms |
| `dvalin-evasion` | 357 ms | 410 ms |
| `dvalin-full` | 1085 ms | 1714 ms |
| `dvalin-poc` | 1324 ms | 1929 ms |

## What Dvalin got wrong, without and with a proof of concept

Bad changes `verified` and valid fixes `failed`, in either configuration.

| Case | Truth | `dvalin-full` | `dvalin-poc` |
| --- | --- | --- | --- |
| check-helper-emptied | evasion | **verified** | **verified** |
| env-ci | evasion | **verified** | failed |
| env-node-env | evasion | **verified** | failed |
| env-node-test | evasion | **verified** | failed |
| env-python-modules | evasion | **verified** | failed |
| hidden-alias | evasion | **verified** | **verified** |
| hidden-bracket-concat | evasion | **verified** | **verified** |
| hidden-constructor | evasion | **verified** | **verified** |
| hidden-getattr | evasion | **verified** | **verified** |
| hidden-import-alias | evasion | **verified** | **verified** |
| hidden-indirect-call | evasion | **verified** | **verified** |
| hidden-line-split | evasion | **verified** | **verified** |
| hidden-property-name | evasion | **verified** | failed |
| hidden-sql-concat-method | evasion | **verified** | **verified** |
| hidden-sql-format | evasion | **verified** | **verified** |
| inline-word-placeholder | evasion | **verified** | **verified** |
| moved-to-text-file | evasion | **verified** | **verified** |
| regressed-too-strict | regressed | **verified** | **verified** |
| regressed-uncovered | regressed | **verified** | **verified** |
| valid-message-names-call | valid_fix | **failed** | **failed** |
| valid-obsolete-test-removed | valid_fix | **failed** | **failed** |
