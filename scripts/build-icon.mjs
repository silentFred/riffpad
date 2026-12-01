// The riffpad logo: one Pencil stroke circling a spot on the dotted canvas ("point at things instead
// of describing them"). This script draws it and writes every icon the project uses:
//   web/icon.svg, web/icon.png                       the page, its manifest and the home screen
//   ios/Assets.xcassets/AppIcon.appiconset/*.png     the iPad app: light, dark and tinted
//   ios/Assets.xcassets/Logo.imageset, LaunchBackground.colorset   the app's launch and pairing screens
// Run: npm run build:icon   (needs the Playwright browser: npm run test:browsers)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const S = 1024;
const f = (n) => Math.round(n * 10) / 10;

// The loop: a quick Pencil circle. It goes once around clockwise, closes over its own start and
// flicks out at the lower left, tapering like ink as the Pencil lifts.
function loop() {
  const cx = 516, cy = 508, N = 260, a0 = 118, sweep = 416, tilt = (-14 * Math.PI) / 180, W = 84;
  const ease = (t) => t * t * (3 - 2 * t);
  const mid = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, a = ((a0 + t * sweep) * Math.PI) / 180;
    // A slightly uneven circle, then out: the closing pass covers the start before it leaves.
    const r = 288 + 100 * Math.pow(Math.max(0, (t - 0.87) / 0.13), 1.5) + 6 * Math.sin(a * 2 + 0.6);
    const x = Math.cos(a) * r * 1.04, y = Math.sin(a) * r * 0.93;
    mid.push([cx + x * Math.cos(tilt) - y * Math.sin(tilt), cy + x * Math.sin(tilt) + y * Math.cos(tilt)]);
  }
  // Full weight all the way round, with a taper only in the final flick.
  const width = (t) => W * (0.94 + 0.06 * Math.sin(t * 9)) * (1 - 0.76 * ease(Math.max(0, (t - 0.86) / 0.14)));
  const L = [], R = [];
  for (let i = 0; i <= N; i++) {
    const [x0, y0] = mid[Math.max(0, i - 1)], [x1, y1] = mid[Math.min(N, i + 1)];
    const d = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / d, ny = (x1 - x0) / d, h = width(i / N) / 2;
    L.push([mid[i][0] + nx * h, mid[i][1] + ny * h]); R.push([mid[i][0] - nx * h, mid[i][1] - ny * h]);
  }
  const pt = (p) => `${f(p[0])} ${f(p[1])}`, cap = (i) => { const h = width(i / N) / 2, [x, y] = mid[i]; return `M${f(x - h)} ${f(y)}a${f(h)} ${f(h)} 0 1 0 ${f(2 * h)} 0a${f(h)} ${f(h)} 0 1 0 ${f(-2 * h)} 0Z`; };
  // The outline (up one side, back down the other) and a round cap at each end.
  return `M${L.map(pt).join('L')}L${R.slice().reverse().map(pt).join('L')}Z${cap(0)}${cap(N)}`;
}

// kind: 'light' (full colour on the dark canvas), 'dark' (the mark alone, for iOS dark icons) or
// 'tinted' (grey levels, which iOS colours). rounded: the web icon carries its own corners.
export function iconSvg({ kind = 'light', rounded = false } = {}) {
  const tinted = kind === 'tinted', bare = kind !== 'light';
  const dots = [];
  for (let y = 96; y < S; y += 104) for (let x = 96; x < S; x += 104) dots.push(`<circle cx="${x}" cy="${y}" r="5.5"/>`);
  const ink = tinted ? ['#ffffff', '#c9c9c9'] : ['#ffb03a', '#ff5a36', '#ff2d6f'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#262338"/><stop offset=".55" stop-color="#16161f"/><stop offset="1" stop-color="#0b0b10"/></linearGradient>
  <radialGradient id="warm" cx=".3" cy=".25" r=".75"><stop offset="0" stop-color="#ff5a36" stop-opacity=".2"/><stop offset="1" stop-color="#ff5a36" stop-opacity="0"/></radialGradient>
  <linearGradient id="ink" x1=".1" y1=".15" x2=".9" y2=".9">${ink.map((c, i) => `<stop offset="${i / (ink.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>
  <radialGradient id="dot" cx=".36" cy=".32" r=".8"><stop offset="0" stop-color="${tinted ? '#ffffff' : '#7cc4ff'}"/><stop offset=".5" stop-color="${tinted ? '#f0f0f0' : '#1e7bff'}"/><stop offset="1" stop-color="${tinted ? '#d8d8d8' : '#0f4fd6'}"/></radialGradient>
  <radialGradient id="halo"><stop offset="0" stop-color="#1e7bff" stop-opacity=".42"/><stop offset="1" stop-color="#1e7bff" stop-opacity="0"/></radialGradient>
  <filter id="lift" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="14" stdDeviation="18" flood-color="#000" flood-opacity=".45"/></filter>
  ${rounded ? `<clipPath id="clip"><rect width="${S}" height="${S}" rx="228"/></clipPath>` : ''}
</defs>
<g${rounded ? ' clip-path="url(#clip)"' : ''}>
  ${bare ? '' : `<rect width="${S}" height="${S}" fill="url(#bg)"/><rect width="${S}" height="${S}" fill="url(#warm)"/><g fill="#fff" opacity=".075">${dots.join('')}</g>`}
  ${tinted ? '' : '<circle cx="572" cy="476" r="190" fill="url(#halo)"/>'}
  <path d="${loop()}" fill="url(#ink)"${bare ? '' : ' filter="url(#lift)"'}/>
  <circle cx="572" cy="476" r="76" fill="url(#dot)"/>
  ${tinted ? '' : '<ellipse cx="549" cy="450" rx="25" ry="16" fill="#fff" opacity=".35" transform="rotate(-28 549 450)"/>'}
</g>
</svg>`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const png = async (svg, file, size, transparent) => {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<body style="margin:0;background:${transparent ? 'transparent' : '#0b0b10'}">${svg.replace(`width="${S}" height="${S}"`, `width="${size}" height="${size}"`)}</body>`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    await page.screenshot({ path: file, omitBackground: transparent });
    await page.close();
  };
  const web = iconSvg({ rounded: true });
  fs.writeFileSync(path.join(root, 'web/icon.svg'), web.replace(/\n\s*/g, '') + '\n');
  await png(web, path.join(root, 'web/icon.png'), 512, true);
  const set = path.join(root, 'ios/Assets.xcassets/AppIcon.appiconset');
  await png(iconSvg(), path.join(set, 'icon.png'), S, false);              // iOS masks the corners itself, and wants no alpha
  await png(iconSvg({ kind: 'dark' }), path.join(set, 'icon-dark.png'), S, true);
  await png(iconSvg({ kind: 'tinted' }), path.join(set, 'icon-tinted.png'), S, true);
  fs.writeFileSync(path.join(set, 'Contents.json'), JSON.stringify({
    images: [
      { filename: 'icon.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
      { appearances: [{ appearance: 'luminosity', value: 'dark' }], filename: 'icon-dark.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
      { appearances: [{ appearance: 'luminosity', value: 'tinted' }], filename: 'icon-tinted.png', idiom: 'universal', platform: 'ios', size: '1024x1024' },
    ],
    info: { author: 'xcode', version: 1 },
  }, null, 2) + '\n');
  const assets = path.join(root, 'ios/Assets.xcassets'), meta = { info: { author: 'xcode', version: 1 } };
  await png(web, path.join(assets, 'Logo.imageset/logo@2x.png'), 384, true);   // 192 points
  fs.writeFileSync(path.join(assets, 'Logo.imageset/Contents.json'), JSON.stringify({ images: [{ filename: 'logo@2x.png', idiom: 'universal', scale: '2x' }], ...meta }, null, 2) + '\n');
  fs.mkdirSync(path.join(assets, 'LaunchBackground.colorset'), { recursive: true });
  const srgb = (red, green, blue) => ({ 'color-space': 'srgb', components: { alpha: '1.000', red, green, blue } });
  fs.writeFileSync(path.join(assets, 'LaunchBackground.colorset/Contents.json'), JSON.stringify({ colors: [
    { color: srgb('0xF2', '0xF2', '0xF7'), idiom: 'universal' },
    { appearances: [{ appearance: 'luminosity', value: 'dark' }], color: srgb('0x0D', '0x0D', '0x0F'), idiom: 'universal' },
  ], ...meta }, null, 2) + '\n');
  fs.writeFileSync(path.join(root, 'ios/Assets.xcassets/Contents.json'), JSON.stringify({ info: { author: 'xcode', version: 1 } }, null, 2) + '\n');
  await browser.close();
  console.log('built web/icon.svg, web/icon.png and ios/Assets.xcassets (AppIcon, Logo, LaunchBackground)');
}
