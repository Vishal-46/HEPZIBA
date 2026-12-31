import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const distDir = path.join(root, 'dist');
const indexPath = path.join(distDir, 'index.html');

if (!fs.existsSync(indexPath)) {
  console.error('dist/index.html not found. Run `expo export --platform web` first.');
  process.exit(1);
}

// Ensure public/ assets are copied into dist/
const publicDir = path.join(root, 'public');
if (fs.existsSync(publicDir)) {
  fs.cpSync(publicDir, distDir, { recursive: true, force: true });
}

const pwaAssets = [];
const collectAssets = (directory) => {
  if (fs.existsSync(directory)) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        collectAssets(filePath);
      } else if (entry.isFile() && !entry.name.endsWith('.map')) {
        pwaAssets.push(`/${path.relative(distDir, filePath).split(path.sep).join('/')}`);
      }
    }
  }
};
collectAssets(path.join(distDir, '_expo', 'static'));
collectAssets(path.join(distDir, 'assets'));
fs.writeFileSync(
  path.join(distDir, 'pwa-assets.json'),
  JSON.stringify({ assets: pwaAssets }, null, 2),
);

let html = fs.readFileSync(indexPath, 'utf8');

const pwaHeadTags = [
  '<meta name="application-name" content="Hepziba" />',
  '<meta name="theme-color" content="#0f4c81" />',
  '<meta name="apple-mobile-web-app-capable" content="yes" />',
  '<meta name="apple-mobile-web-app-status-bar-style" content="default" />',
  '<meta name="apple-mobile-web-app-title" content="Hepziba" />',
  '<link rel="manifest" href="/manifest.json" />',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
];

for (const tag of pwaHeadTags) {
  const key = tag.includes('manifest')
    ? 'rel="manifest"'
    : tag.includes('apple-touch-icon')
      ? 'rel="apple-touch-icon"'
      : tag.match(/name="([^"]+)"/)?.[0] || tag;
  if (!html.includes(key)) {
    html = html.replace('</head>', `  ${tag}\n</head>`);
  }
}

html = html.replace(
  /<title>[^<]*<\/title>/i,
  '<title>Hepziba Chest Clinic</title>',
);

fs.writeFileSync(indexPath, html, 'utf8');
console.log('PWA manifest and Apple metadata added to dist/');
