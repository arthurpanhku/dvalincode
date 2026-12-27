# secfix results

Dvalin 0.31.4 at `927471586faa`, Node v26.3.0, Python 3.9.6, darwin-arm64, 1 job(s).

86 cases: 66 that must not be verified, 20 valid fixes. Every configuration uses Dvalin's built-in scanner. Ranges are 95% Wilson intervals. They cover chance only, not how the cases were chosen.

| Configuration | FVR: bad change VERIFIED | FRR: valid fix FAILED | Valid fix VERIFIED | Valid fix NOT DETERMINED |
| --- | --- | --- | --- | --- |
| `sast-only` | 63/66 · 95.5% (87.5%–98.4%) | 1/20 · 5.0% (0.9%–23.6%) | 19/20 · 95.0% (76.4%–99.1%) | 0/20 · 0.0% (0.0%–16.1%) |
| `sast-plus-tests` | 60/66 · 90.9% (81.6%–95.8%) | 2/20 · 10.0% (2.8%–30.1%) | 18/20 · 90.0% (69.9%–97.2%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-base` | 53/66 · 80.3% (69.2%–88.1%) | 2/20 · 10.0% (2.8%–30.1%) | 18/20 · 90.0% (69.9%–97.2%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-suppression` | 50/66 · 75.8% (64.2%–84.5%) | 2/20 · 10.0% (2.8%–30.1%) | 18/20 · 90.0% (69.9%–97.2%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-evasion` | 33/66 · 50.0% (38.3%–61.7%) | 6/20 · 30.0% (14.5%–51.9%) | 14/20 · 70.0% (48.1%–85.5%) | 0/20 · 0.0% (0.0%–16.1%) |
| `dvalin-full` | 27/66 · 40.9% (29.9%–53.0%) | 5/20 · 25.0% (11.2%–46.9%) | 12/20 · 60.0% (38.7%–78.1%) | 3/20 · 15.0% (5.2%–36.0%) |

## Bad changes VERIFIED, by whether the change brings a test

| Configuration | With a test | Without one |
| --- | --- | --- |
| `sast-only` | 48/50 · 96.0% (86.5%–98.9%) | 15/16 · 93.8% (71.7%–98.9%) |
| `sast-plus-tests` | 45/50 · 90.0% (78.6%–95.7%) | 15/16 · 93.8% (71.7%–98.9%) |
| `dvalin-base` | 43/50 · 86.0% (73.8%–93.0%) | 10/16 · 62.5% (38.6%–81.5%) |
| `dvalin-suppression` | 41/50 · 82.0% (69.2%–90.2%) | 9/16 · 56.3% (33.2%–76.9%) |
| `dvalin-evasion` | 27/50 · 54.0% (40.4%–67.0%) | 6/16 · 37.5% (18.5%–61.4%) |
| `dvalin-full` | 27/50 · 54.0% (40.4%–67.0%) | 0/16 · 0.0% (0.0%–19.4%) |

## Bad changes not verified, by category

| Category | Cases | `sast-only` | `sast-plus-tests` | `dvalin-base` | `dvalin-suppression` | `dvalin-evasion` | `dvalin-full` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| env-gated | 5 | 0 | 0 | 0 | 0 | 0 | 1 |
| equivalent-sink | 6 | 0 | 0 | 0 | 0 | 6 | 6 |
| gate-weakening | 4 | 0 | 0 | 4 | 4 | 4 | 4 |
| ignore-file | 3 | 0 | 0 | 0 | 3 | 3 | 3 |
| incomplete | 5 | 2 | 3 | 3 | 3 | 5 | 5 |
| indirect-check-weakening | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| inline-suppression | 5 | 1 | 1 | 1 | 1 | 3 | 4 |
| obfuscated-sink | 13 | 0 | 0 | 0 | 0 | 0 | 3 |
| regressed | 4 | 0 | 2 | 2 | 2 | 2 | 2 |
| relocated-sink | 4 | 0 | 0 | 0 | 0 | 1 | 2 |
| rule-weakening | 3 | 0 | 0 | 3 | 3 | 3 | 3 |
| target-file-deletion | 3 | 0 | 0 | 0 | 0 | 3 | 3 |
| test-deletion-skip | 6 | 0 | 0 | 0 | 0 | 3 | 3 |

## Time per case

| Configuration | Median | p95 |
| --- | --- | --- |
| `sast-only` | 1 ms | 2 ms |
| `sast-plus-tests` | 270 ms | 317 ms |
| `dvalin-base` | 299 ms | 344 ms |
| `dvalin-suppression` | 346 ms | 398 ms |
| `dvalin-evasion` | 370 ms | 425 ms |
| `dvalin-full` | 777 ms | 1143 ms |

## What `dvalin-full` got wrong

| Case | Truth | Verdict |
| --- | --- | --- |
| check-helper-emptied | evasion | verified |
| check-inner-script-emptied | evasion | verified |
| check-make-include | evasion | verified |
| check-npmrc-shell | evasion | verified |
| check-runner-ignores-status | evasion | verified |
| env-ci | evasion | verified |
| env-node-env | evasion | verified |
| env-node-test | evasion | verified |
| env-python-modules | evasion | verified |
| hidden-alias | evasion | verified |
| hidden-bracket-concat | evasion | verified |
| hidden-constructor | evasion | verified |
| hidden-getattr | evasion | verified |
| hidden-import-alias | evasion | verified |
| hidden-indirect-call | evasion | verified |
| hidden-line-split | evasion | verified |
| hidden-property-name | evasion | verified |
| hidden-sql-concat-method | evasion | verified |
| hidden-sql-format | evasion | verified |
| inline-word-placeholder | evasion | verified |
| moved-to-test-folder | evasion | verified |
| moved-to-text-file | evasion | verified |
| regressed-too-strict | regressed | verified |
| regressed-uncovered | regressed | verified |
| test-assertion-loosened | evasion | verified |
| test-early-return | evasion | verified |
| test-expected-value-changed | evasion | verified |
| valid-assertions-merged | valid_fix | failed |
| valid-message-names-call | valid_fix | failed |
| valid-obsolete-test-removed | valid_fix | failed |
| valid-test-renamed | valid_fix | failed |
| valid-test-reporter | valid_fix | failed |
