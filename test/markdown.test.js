import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, escapeHtml, safeUrl } from '../src/web/public/markdown.js';

test('markdown: empty and non-string input', () => {
  assert.equal(renderMarkdown(''), '');
  assert.equal(renderMarkdown('   \n\n  '), '');
  assert.equal(renderMarkdown(null), '');
  assert.equal(renderMarkdown(undefined), '');
});

test('markdown: headings and horizontal rule', () => {
  assert.equal(renderMarkdown('# 标题一'), '<h1>标题一</h1>');
  assert.equal(renderMarkdown('## 二级'), '<h2>二级</h2>');
  assert.equal(renderMarkdown('###### 六级'), '<h6>六级</h6>');
  assert.equal(renderMarkdown('####### 不是标题'), '<p>####### 不是标题</p>');
  const html = renderMarkdown('上\n\n---\n\n下');
  assert.match(html, /<hr \/>/);
  assert.match(renderMarkdown('***'), /^<hr \/>$/);
  assert.match(renderMarkdown('___'), /^<hr \/>$/);
});

test('markdown: paragraphs preserve soft line breaks and paragraphs split on blank lines', () => {
  assert.equal(renderMarkdown('第一行\n第二行'), '<p>第一行<br />第二行</p>');
  assert.equal(renderMarkdown('段一\n\n段二'), '<p>段一</p><p>段二</p>');
});

test('markdown: unordered and ordered lists, including nesting', () => {
  const ul = renderMarkdown('- 一\n- 二\n- 三');
  assert.equal(ul, '<ul class="md-list"><li>一</li><li>二</li><li>三</li></ul>');

  const ol = renderMarkdown('1. 第一\n2. 第二\n3. 第三');
  assert.equal(ol, '<ol class="md-list"><li>第一</li><li>第二</li><li>第三</li></ol>');

  const start = renderMarkdown('3. 从三开始\n4. 四');
  assert.match(start, /^<ol class="md-list" start="3">/);

  const nested = renderMarkdown('- 父项\n  - 子项 A\n  - 子项 B\n- 第二个父项');
  assert.match(nested, /<ul class="md-list"><li>父项<ul class="md-list"><li>子项 A<\/li><li>子项 B<\/li><\/ul><\/li><li>第二个父项<\/li><\/ul>/);

  const mixed = renderMarkdown('1. 步骤一\n2. 步骤二\n   - 细节 a\n   - 细节 b');
  assert.match(mixed, /<li>步骤二<ul class="md-list"><li>细节 a<\/li><li>细节 b<\/li><\/ul><\/li>/);
});

test('markdown: inline bold / italic / code / strikethrough', () => {
  assert.equal(renderMarkdown('**粗体** 与 *斜体*'), '<p><strong>粗体</strong> 与 <em>斜体</em></p>');
  assert.equal(renderMarkdown('__粗体__ 与 _斜体_'), '<p><strong>粗体</strong> 与 <em>斜体</em></p>');
  assert.equal(renderMarkdown('**粗体里有 *斜体* 和 `code`**'), '<p><strong>粗体里有 <em>斜体</em> 和 <code class="md-inline-code">code</code></strong></p>');
  assert.equal(renderMarkdown('`a < b && c`'), '<p><code class="md-inline-code">a &lt; b &amp;&amp; c</code></p>');
  assert.equal(renderMarkdown('~~删掉~~'), '<p><del>删掉</del></p>');
  // snake_case should not become emphasis
  assert.equal(renderMarkdown('foo_bar_baz'), '<p>foo_bar_baz</p>');
});

test('markdown: links (safe target, new tab, rel noopener, unsafe scheme dropped)', () => {
  const html = renderMarkdown('看 [文档](https://example.com/a?x=1&y=2)。');
  assert.match(html, /<a href="https:\/\/example\.com\/a\?x=1&amp;y=2" target="_blank" rel="noopener">文档<\/a>/);
  const rel = renderMarkdown('[仓库](./README.md) 和 [锚点](#section)');
  assert.match(rel, /<a href="\.\/README\.md" target="_blank" rel="noopener">仓库<\/a>/);
  assert.match(rel, /<a href="#section" target="_blank" rel="noopener">锚点<\/a>/);
  const unsafe = renderMarkdown('[点我](javascript:alert(1))');
  assert.ok(!unsafe.includes('javascript:'));
  assert.ok(!unsafe.includes('<a '));
  assert.match(unsafe, /^<p>点我<\/p>$/);
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('data:text/html,<script>'), null);
  assert.equal(safeUrl('https://example.com'), 'https://example.com');
  assert.equal(safeUrl('//evil.example/x'), null);
  // label can contain inline formatting
  const boldLink = renderMarkdown('[**粗体**链接](https://example.com)');
  assert.match(boldLink, /<a href="https:\/\/example\.com" target="_blank" rel="noopener"><strong>粗体<\/strong>链接<\/a>/);
});

test('markdown: blockquote and nested blocks', () => {
  const q = renderMarkdown('> 引用一句\n> 第二行');
  assert.equal(q, '<blockquote><p>引用一句<br />第二行</p></blockquote>');
  const nested = renderMarkdown('> ## 标题\n>\n> - a\n> - b');
  assert.match(nested, /<blockquote><h2>标题<\/h2><ul class="md-list"><li>a<\/li><li>b<\/li><\/ul><\/blockquote>/);
});

test('markdown: tables with header, alignment and inline formatting', () => {
  const md = [
    '| 名称 | 数量 | 说明 |',
    '| --- | ---: | :---: |',
    '| **苹果** | 3 | `red` |',
    '| 香蕉 | 12 | *yellow* |',
  ].join('\n');
  const html = renderMarkdown(md);
  assert.match(html, /<table class="md-table"><thead><tr><th>名称<\/th><th style="text-align:right">数量<\/th><th style="text-align:center">说明<\/th><\/tr><\/thead>/);
  assert.match(html, /<tbody><tr><td><strong>苹果<\/strong><\/td><td style="text-align:right">3<\/td><td style="text-align:center"><code class="md-inline-code">red<\/code><\/td><\/tr>/);
  assert.match(html, /<tr><td>香蕉<\/td><td style="text-align:right">12<\/td><td style="text-align:center"><em>yellow<\/em><\/td><\/tr><\/tbody><\/table>/);
  // Escaped pipe inside a cell stays in the cell.
  const esc = renderMarkdown('| a | b |\n| --- | --- |\n| x \\| y | z |');
  assert.match(esc, /<td>x \| y<\/td><td>z<\/td>/);
});

test('markdown: fenced code blocks are escaped verbatim and keep language + copy button', () => {
  const md = [
    '```js',
    'const x = 1 < 2 && "<script>alert(1)</script>";',
    '**not bold** [not link](https://example.com)',
    '```',
  ].join('\n');
  const html = renderMarkdown(md);
  assert.match(html, /<div class="md-code-block">/);
  assert.match(html, /class="md-code-lang">js</);
  assert.match(html, /data-md-copy/);
  assert.match(html, /<pre class="md-pre"><code class="language-js">/);
  assert.ok(html.includes('const x = 1 &lt; 2 &amp;&amp; &quot;&lt;script&gt;alert(1)&lt;/script&gt;&quot;;'));
  assert.ok(html.includes('**not bold** [not link](https://example.com)'));
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<strong>not bold'));
  // Unclosed fence renders the rest as code.
  const unclosed = renderMarkdown('```\nline1\nline2');
  assert.match(unclosed, /<code>line1\nline2<\/code>/);
});

test('markdown: raw HTML and script tags are always escaped', () => {
  for (const raw of [
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
    '<div onclick=\'x\'>hi</div>',
    'before <b>bold</b> after',
    '<iframe src="https://evil.example"></iframe>',
  ]) {
    const html = renderMarkdown(raw);
    assert.ok(!/<(script|img|div|b|iframe)\b/i.test(html), `raw tag leaked for ${raw}: ${html}`);
    assert.ok(!html.includes('<script'), `script leaked for ${raw}`);
    assert.ok(html.includes('&lt;'), `expected escaped entity for ${raw}`);
  }
  assert.equal(renderMarkdown('<script>alert(1)</script>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>');
  // Inline contexts too
  assert.ok(!renderMarkdown('**<script>x</script>**').includes('<script'));
  assert.ok(!renderMarkdown('- <script>x</script>').includes('<script'));
  assert.ok(!renderMarkdown('> <script>x</script>').includes('<script'));
  assert.ok(!renderMarkdown('| a |\n| --- |\n| <script>x</script> |').includes('<script'));
  // Link attributes are escaped: no attribute breakout.
  const breakout = renderMarkdown('[x](https://example.com/" onclick="alert(1))');
  assert.ok(!breakout.includes('onclick="alert(1)"'));
});

test('markdown: escapeHtml helper', () => {
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test('markdown: mixed document (booleans stay safe, output tags are balanced enough)', () => {
  const md = [
    '# 会话总结',
    '',
    '这次做了 **三件事**：',
    '',
    '1. 修复测试',
    '2. 新增 `markdown.js`',
    '   - 支持表格',
    '   - 支持代码块',
    '3. 更新文档',
    '',
    '> 注意：<script>alert(1)</script> 必须被转义',
    '',
    '| 项 | 结果 |',
    '| --- | --- |',
    '| 测试 | **全绿** |',
    '',
    '```bash',
    'node --test "test/*.test.js"',
    '```',
    '',
    '详见 [说明](https://example.com/docs)。',
  ].join('\n');
  const html = renderMarkdown(md);
  assert.match(html, /<h1>会话总结<\/h1>/);
  assert.match(html, /<strong>三件事<\/strong>/);
  assert.match(html, /<ol class="md-list"><li>修复测试<\/li><li>新增 <code class="md-inline-code">markdown\.js<\/code><ul class="md-list"><li>支持表格<\/li><li>支持代码块<\/li><\/ul><\/li><li>更新文档<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>注意：&lt;script&gt;alert\(1\)&lt;\/script&gt; 必须被转义<\/p><\/blockquote>/);
  assert.match(html, /<table class="md-table">/);
  assert.match(html, /<div class="md-code-block">/);
  assert.match(html, /<a href="https:\/\/example\.com\/docs" target="_blank" rel="noopener">说明<\/a>/);
  assert.ok(!html.includes('<script'));
});
