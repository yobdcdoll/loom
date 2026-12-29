# Task: implement `slugify(text)`

Implement `slugify` in `slugify.py` so that it converts arbitrary text into a URL-friendly slug.

## Rules

1. Lowercase the input.
2. Every run of whitespace (spaces, tabs, newlines) and underscores (`_`) becomes a single hyphen `-`.
3. Keep only ASCII letters `a-z`, digits `0-9` and hyphens `-`; drop all other characters (punctuation, symbols, non-ASCII).
4. Collapse repeated hyphens into one, and strip leading/trailing hyphens.
5. Empty input, whitespace-only input, or input that yields no letters/digits returns `""`.

## Scope

- Edit **only** `slugify.py`.
- Do **not** modify `tests/`.
- Do **not** commit or push.

## Verify

```bash
python -m unittest discover -s tests -v
```

Baseline: the test suite currently **fails**; it must pass after the change.
