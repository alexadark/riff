Review type: functional.

Goal: decide whether the staged candidate delivers the phase outcome and every `done_when` criterion, without breaking existing behavior.

Check in particular:

- Each `done_when` criterion and the phase outcome, traced to the code that implements it.
- Regressions in behavior the phase didn't mean to change, in callers of the functions it modified.
- Error and empty states a user will reach on the paths the criteria describe.
- Reuse: new code that duplicates an existing component, service or helper (MEDIUM at most).
- Tests: flag a test that cannot fail or only restates the implementation, and a costly behavior left with no check at all (MEDIUM at most). Never ask for more tests for coverage.

`criteria` answers the numbered `done_when` lines of the context, one entry per line, in the same order, with `index` (1 for the first line) and `text` copied from that line:

- `met`: the code does what the line says. `file` and `line` give the location you actually read that shows it, not the first match of a search.
- `unmet`: the code doesn't do it, or does something else. `file` and `line` point at where it falls short. An unmet line fails the review; also list it as a finding.
- `unverifiable`: neither the code nor the validation receipt can show it (it needs production, a person, or a service you can't read). `file` and `line` are null.
- `note`: one short sentence on what you checked.
