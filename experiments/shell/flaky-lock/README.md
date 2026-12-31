# Flaky Windows CI: sessions store lock (issue #29)

## Symptom

`test/sessions.test.js` intermittently failed on `windows-latest` CI (PR #14, PR #27,
both passed on re-run) with:

```
SessionStoreError: cannot acquire sessions lock: EPERM: operation not permitted, open '...\sessions.json.lock'
```

(code `SESSION_STORE_WRITE_FAILED`) inside `withStoreLock`'s `fs.openSync(file, 'wx')`.

## Root cause

1. **Only `EEXIST` was treated as contention.** On Windows `CreateFile(..., CREATE_NEW)`
   can fail with `EPERM`/`EACCES`/`EBUSY` instead of `EEXIST` when the lock file is in
   the "delete pending" state (unlinked by the holder while another handle — e.g. a
   virus scanner or a racing waiter — still references it) or is briefly held by a
   scanner. `withStoreLock` threw `SESSION_STORE_WRITE_FAILED` on the first such error.
2. **Stale-lock cleanup had no error/timing guards.** The old `catch` around
   `statSync`/`rmSync` swallowed every error and immediately `continue`d:
   - if `rmSync` failed with `EPERM`/`EBUSY` (Windows cannot unlink a file with an open
     handle), the next `openSync` could again return `EPERM` → fatal write failure;
   - the `continue` paths skipped the timeout check and the sleep, allowing a tight
     loop against a delete-pending file.
3. **No ownership check.** Deleting a stale lock by path alone has a TOCTOU race: a
   waiter could reap the lock, another waiter could create a fresh lock, and the first
   waiter could still delete the new lock; the original finally block also unconditionally
   removed the lock path even if it no longer owned it.
4. **Test holder** created the lock with non-exclusive `writeFileSync` and unlinked it
   with a bare `rmSync({ force: true })`, without tolerating Windows unlink failures.

## Fix

`src/sessions.js` (`withStoreLock`, exported for deterministic tests):

- Contention codes `EEXIST`, `EPERM`, `EACCES`, `EBUSY` are retried with bounded
  exponential backoff + jitter (15 ms → 60 ms cap) until `timeoutMs`
  (`DEFAULT_LOCK_TIMEOUT_MS = 5000` unchanged, `STALE_LOCK_MS = 30_000` unchanged, lock
  path unchanged). Non-contention errors (e.g. `ENOENT`) still fail immediately as
  `SESSION_STORE_WRITE_FAILED`; persistent `EPERM/EACCES/EBUSY` past timeout fail as
  `SESSION_STORE_WRITE_FAILED` with the underlying error; persistent `EEXIST` fails as
  `SESSION_STORE_LOCKED`.
- Stale-lock reap re-confirms staleness before deleting: `stat` → read content →
  re-`stat` (same mtime/size) → re-read (same content) → `rmSync`; `ENOENT` is ignored,
  `EPERM`/`EBUSY` on unlink is treated as contention (retry with backoff), and a fresh
  replacement lock is never deleted (TOCTOU-safe against content/mtime change).
- Owner token: the lock file now contains `<pid> <timestamp> <random token>`. The
  finally path closes its fd first, then removes the lock only if the content still
  carries its own token; `ENOENT` and transient unlink failures are ignored (the lock
  then expires via `STALE_LOCK_MS` instead of masking the caller result).
- Test options `fsImpl`/`now`/`sleep`/`token`/`timeoutMs`/`staleLockMs` exist only for
  deterministic unit tests; production calls use the defaults.

`test/sessions.test.js`:

- Windows lock behaviour documented at the top of the file.
- Holder in the fresh-lock test now uses exclusive `openSync(lock, 'wx')`, closes the
  fd before unlinking, and retries `rmSync({ force: true, maxRetries, retryDelay })`
  on transient Windows unlink errors.
- New deterministic tests (injected `fsImpl`, no flaky timing):
  - transient `EPERM`/`EACCES`/`EBUSY` from `openSync` retried then succeeds;
  - `ENOENT` fails immediately; persistent `EACCES` retried only until timeout then
    `SESSION_STORE_WRITE_FAILED`; persistent `EEXIST` → `SESSION_STORE_LOCKED` and the
    other owner's lock is untouched;
  - stale lock reaped only after re-confirming staleness; simulated TOCTOU where a
    fresh lock replaces the stale one is not deleted;
  - release removes only its own lock (token mismatch leaves the new owner's lock),
    and tolerates `EPERM`/`ENOENT` on unlink.
- Existing concurrent no-lost-updates and stale/fresh lock tests kept intact.

## Local stress verification (Windows 11, Node v24.22.3)

Command:

```bash
pass=0; fail=0
for i in $(seq 1 35); do
  start=$(date +%s%3N)
  if node --test test/sessions.test.js >/dev/null 2>&1; then pass=$((pass+1)); else fail=$((fail+1)); fi
  end=$(date +%s%3N); echo "$i $((end-start))ms"
done
echo "pass=$pass fail=$fail"
```

Result (per-run log in `stress.log`):

- 35 runs, 35 pass, 0 fail
- Each run: 10 tests, 10 pass
- Duration: min 654 ms, max 850 ms, mean 753.7 ms

Full suite after the change (`node --test "test/*.test.js"`): 259 tests, 258 pass,
0 fail, 1 skipped (pre-existing POSIX-only skip), duration ~3.7 s.

## Remaining risk

Windows antivirus can still transiently block the `renameSync(tmp, sessions.json)` in
`writeStore` or `rmSync` of the holder in the test, which is outside the lock path
reported by this issue; no such failure was observed in 35 local runs.
