#!/usr/bin/env node
/*
  Zero-dependency standalone bundler for Clear Path Ledger.
  Inlines styles.css and js/*.js into a single portable HTML file.
  Usage: node scripts/bundle.js [outputPath]
*/
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '..');
const outPath = path.resolve(process.argv[2] || path.join(root, 'dist', 'ledger-app.html'));
const jsFiles = ['js/utils.js', 'js/db.js', 'js/budget.js', 'js/csv.js', 'js/app.js'];

let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
const combinedJs = jsFiles
  .map((f) => `/* === ${f} === */\n` + fs.readFileSync(path.join(root, f), 'utf8'))
  .join('\n\n');

// Remove external manifest/icon links that do not exist next to a standalone single-file HTML
html = html.replace(/<link\s+rel="manifest"[^>]*>\s*/i, () => '');
html = html.replace(/<link\s+rel="icon"[^>]*>\s*/i, () => '');

// Allow the inlined <script> in the standalone bundle while keeping all other CSP rules intact
html = html.replace(/script-src\s+'self'(?:\s+file:)?/i, () => "script-src 'unsafe-inline'");

// Inline styles.css using a function replacer (avoids JS String.replace $' / $& substitution bugs)
const cssLinkRe = /<link\s+rel="stylesheet"\s+href="(?:\.\/)?styles\.css"\s*\/?>/i;
assert.ok(cssLinkRe.test(html), 'Could not find styles.css <link> tag in index.html');
html = html.replace(cssLinkRe, () => `<style>\n${css}\n</style>`);

// Remove individual <script defer src="..."> tags and inject one inline <script> at end of <body>
for (const f of jsFiles) {
  const re = new RegExp(`\\s*<script\\s+defer\\s+src="(?:\\.\\/)?${f.replace('.', '\\.')}"\\s*><\\/script>`, 'i');
  assert.ok(re.test(html), `Could not find <script defer> tag for ${f}`);
  html = html.replace(re, () => '');
}

assert.ok(/<\/body>/i.test(html), 'Could not find </body> tag in index.html');
const safeCombinedJs = combinedJs.replace(/<\/script/gi, '<\\/script');
html = html.replace(/<\/body>/i, () => `<script>\n${safeCombinedJs}\n</script>\n</body>`);

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html, 'utf8');

// Verify no un-inlined local CSS/JS tags remain in the HTML markup (ignoring comments, style & script bodies)
const markupOnly = html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<style[\s\S]*?<\/style>/gi, '')
  .replace(/<script[\s\S]*?<\/script>/gi, '');

assert.ok(!/<link[^>]+styles\.css/i.test(markupOnly), 'Un-inlined stylesheet tag found in bundle');
assert.ok(!/<script[^>]+src=/i.test(markupOnly), 'External script tag found in bundle');

console.log(`Bundled ${path.relative(process.cwd(), outPath) || outPath} (${(html.length / 1024).toFixed(1)} KB)`);
