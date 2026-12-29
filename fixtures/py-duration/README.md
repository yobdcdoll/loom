# Task: implement `parse_duration(text)`

Implement `parse_duration` in `duration.py` so that it parses a duration string into a number of seconds.

## Rules

1. Input is a string of one or more segments `<integer><unit>`, where unit is `h` (hours), `m` (minutes) or `s` (seconds), lowercase only.
2. Segments must appear in strictly descending unit order (`h` then `m` then `s`); each unit may appear at most once.
3. Each integer is one or more ASCII digits (`0` allowed). Non-negative only; no decimals, signs, or underscores.
4. Whitespace around the input and between segments is allowed; whitespace between a number and its unit is not.
5. Empty input or any input not matching the rules raises `ValueError`.

Examples: `"45s"` -> 45, `"1h30m"` -> 5400, `"1h2m3s"` -> 3723, `" 2m 5s "` -> 125, `"0s"` -> 0.

## Scope

- Edit **only** `duration.py`.
- Do **not** modify `tests/`.
- Do **not** commit or push.

## Verify

```bash
python -m unittest discover -s tests -v
```

Baseline: the test suite currently **fails**; it must pass after the change.
