// Install diagnostic resources into the built bundle, never upstream source.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function stageDiagnostics(resources) {
  const path = join(resources, 'popup.html');
  const html = readFileSync(path, 'utf8');
  if (!html.includes('</head>') || !html.includes('</body>')) {
    throw new Error('popup.html layout changed; cannot install Safari diagnostics');
  }
  for (const name of ['safari-diagnostics.js', 'safari-diagnostics.css']) {
    copyFileSync(fileURLToPath(new URL(`../patches/${name}`, import.meta.url)), join(resources, name));
  }
  if (html.includes('src="safari-diagnostics.js"')) return;
  writeFileSync(path, html
    .replace('</head>', '  <link rel="stylesheet" href="safari-diagnostics.css">\n  </head>')
    .replace('</body>', '  <script src="safari-diagnostics.js" defer></script>\n  </body>'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) {
    console.error('usage: stage-safari-diagnostics.mjs <resources-directory>');
    process.exit(2);
  }
  stageDiagnostics(process.argv[2]);
}
