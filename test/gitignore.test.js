import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { parseGitignore, globToRegex, evaluateRules, isIgnoredByRules, createGitignoreMatcher } from '../src/gitignore.js';
import { makeTempDir } from './_helpers.js';

test('gitignore parser: comments, blanks, negation, directory-only, anchored and glob tokens', () => {
  const rules = parseGitignore(
    [
      '',
      '# secrets and logs',
      '   ',
      'ignored-secret.env',
      '*.log',
      '!keep.log',
      'secret/',
      '/rootonly',
      'docs/*.md',
      'file?.txt',
      'a/**/b',
      '**/tmp/**',
      'build/',
      'trailing-spaces   ',
    ].join('\r\n'),
  );
  const ignored = (p, isDirectory = false) => isIgnoredByRules(rules, p, { isDirectory });

  // Plain basename patterns match at any depth.
  assert.equal(ignored('ignored-secret.env'), true);
  assert.equal(ignored('nested/deep/ignored-secret.env'), true);
  assert.equal(ignored('ignored-secret.env.bak'), false);
  assert.equal(ignored('trailing-spaces'), true, 'trailing spaces are stripped');

  // `*.log` + `!keep.log`.
  assert.equal(ignored('app.log'), true);
  assert.equal(ignored('logs/app.log'), true);
  assert.equal(ignored('keep.log'), false);
  assert.equal(ignored('logs/keep.log'), false);
  assert.equal(ignored('keep.log.bak'), false);

  // Directory-only `secret/`: matches directory and its contents, not a file named secret.
  assert.equal(ignored('secret', true), true);
  assert.equal(ignored('nested/secret', true), true);
  assert.equal(ignored('secret', false), false, 'directory-only pattern does not match a regular file');
  assert.equal(ignored('secret/token.txt'), true);
  assert.equal(ignored('nested/secret/deep/token.txt'), true);
  assert.equal(ignored('secretary/token.txt'), false);

  // Anchored `/rootonly`.
  assert.equal(ignored('rootonly'), true);
  assert.equal(ignored('sub/rootonly'), false);

  // Pattern with a slash is anchored to the .gitignore directory.
  assert.equal(ignored('docs/a.md'), true);
  assert.equal(ignored('docs/nested/a.md'), false);
  assert.equal(ignored('other/docs/a.md'), false);

  // `?` matches exactly one non-slash character.
  assert.equal(ignored('file1.txt'), true);
  assert.equal(ignored('fileA.txt'), true);
  assert.equal(ignored('sub/file1.txt'), true);
  assert.equal(ignored('file12.txt'), false);

  // `**` in the leading / middle / trailing position.
  assert.equal(ignored('a/b'), true);
  assert.equal(ignored('a/x/y/b'), true);
  assert.equal(evaluateRules(rules, 'a/b/c', false), false, 'a/**/b does not match a/b/c itself');
  assert.equal(ignored('a/b/c'), true, 'a/b is ignored as a directory, so its contents are too');
  assert.equal(ignored('tmp/cache.txt'), true);
  assert.equal(ignored('sub/tmp/cache.txt'), true);
  assert.equal(ignored('x/y/tmp/deep/cache.txt'), true);
  assert.equal(ignored('sub/tmpfile/cache.txt'), false);
  assert.equal(ignored('build', true), true);
  assert.equal(ignored('build/out.js'), true);
  assert.equal(ignored('src/build/out.js'), true);
});

test('gitignore semantics: a file cannot be re-included under an ignored parent directory', () => {
  const rules = parseGitignore(['secret/', '!secret/keep.txt', '*.tmp', '!keep.tmp'].join('\n'));
  assert.equal(isIgnoredByRules(rules, 'secret/keep.txt'), true, 'parent directory exclude wins over file negation');
  assert.equal(isIgnoredByRules(rules, 'other/keep.tmp'), false, 'negation works when no parent is excluded');
  assert.equal(isIgnoredByRules(rules, 'other/x.tmp'), true);

  // Negating the directory itself re-includes it and its children.
  const rules2 = parseGitignore(['secret/', '!secret/'].join('\n'));
  assert.equal(isIgnoredByRules(rules2, 'secret', { isDirectory: true }), false);
  assert.equal(isIgnoredByRules(rules2, 'secret/keep.txt'), false);
});

test('gitignore matcher: root and nested .gitignore files, scoping and cache', (t) => {
  const dir = makeTempDir(t, 'loom-gitignore-');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.gitignore'),
    ['ignored-secret.env', '*.log', '!keep.log', 'secret/', '/rootonly', '**/tmp/**', ''].join('\n'),
    'utf8',
  );
  fs.writeFileSync(path.join(dir, 'sub', '.gitignore'), ['*.local', '!keep.local', '/only-here.txt', '!override.log'].join('\n'), 'utf8');
  fs.mkdirSync(path.join(dir, 'secret'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'secret', 'token.txt'), 'x', 'utf8');
  fs.writeFileSync(path.join(dir, 'sub', 'keep.local'), 'x', 'utf8');
  fs.writeFileSync(path.join(dir, 'sub', 'other.local'), 'x', 'utf8');

  const matcher = createGitignoreMatcher(dir);
  assert.equal(matcher.isIgnored('ignored-secret.env'), true);
  assert.equal(matcher.isIgnored('secret/token.txt'), true);
  assert.equal(matcher.isIgnored('rootonly'), true);
  assert.equal(matcher.isIgnored('sub/rootonly'), false);
  assert.equal(matcher.isIgnored('sub/tmp/cache.txt'), true);
  assert.equal(matcher.isIgnored('sub/other.log'), true);
  assert.equal(matcher.isIgnored('keep.log'), false);

  // Nested .gitignore applies only below its directory.
  assert.equal(matcher.isIgnored('sub/other.local'), true);
  assert.equal(matcher.isIgnored('sub/keep.local'), false);
  assert.equal(matcher.isIgnored('other.local'), false);
  assert.equal(matcher.isIgnored('sub/only-here.txt'), true);
  assert.equal(matcher.isIgnored('only-here.txt'), false);
  assert.equal(matcher.isIgnored('sub/deep/only-here.txt'), false);

  // Nested .gitignore can negate a root rule inside its scope.
  assert.equal(matcher.isIgnored('override.log'), true);
  assert.equal(matcher.isIgnored('sub/override.log'), false);

  // No .gitignore at all -> nothing ignored.
  const emptyDir = makeTempDir(t, 'loom-gitignore-empty-');
  const emptyMatcher = createGitignoreMatcher(emptyDir);
  assert.equal(emptyMatcher.isIgnored('anything.txt'), false);
  assert.equal(emptyMatcher.isIgnored('.env'), false);
});

test('gitignore glob compiler: direct regex checks and tolerating bad input', () => {
  assert.ok(globToRegex('**').test('a/b/c'));
  assert.ok(globToRegex('a/**').test('a/b/c'));
  assert.ok(!globToRegex('a/**').test('a'));
  assert.ok(globToRegex('**/x').test('x'));
  assert.ok(globToRegex('**/x').test('a/b/x'));
  assert.ok(!globToRegex('**/x').test('a/xy'));
  assert.ok(globToRegex('*.t?t').test('a.txt'));
  assert.deepEqual(parseGitignore(null), []);
  assert.deepEqual(parseGitignore('\uFEFFx\n').map((r) => r.pattern), ['x'], 'leading BOM is stripped');
  assert.deepEqual(parseGitignore('# only comments\n\n'), []);
  assert.equal(evaluateRules([], 'x'), false);
  assert.equal(isIgnoredByRules([], ''), false);
  assert.equal(isIgnoredByRules(parseGitignore('x'), ''), false);
});
