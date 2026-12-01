// The RiffPad logo: a desert at dawn that looks like a grainy photograph, and a trail of light that draws
// it. The ridge of the front dune is one stroke of light ending in a flare at the summit: the thing being
// made. The colours are Desert Ant's (terracotta, sand, cream). This script draws it and writes every icon
// the project uses:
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

// A Pencil stroke along a cubic Bezier, as a filled outline whose width follows `width(t)`.
function stroke([p0, p1, p2, p3], width, N = 120) {
  const at = (t) => { const u = 1 - t; return [0, 1].map((k) => u * u * u * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t * t * t * p3[k]); };
  const mid = Array.from({ length: N + 1 }, (_, i) => at(i / N)), L = [], R = [];
  for (let i = 0; i <= N; i++) {
    const [x0, y0] = mid[Math.max(0, i - 1)], [x1, y1] = mid[Math.min(N, i + 1)];
    const d = Math.hypot(x1 - x0, y1 - y0) || 1, nx = -(y1 - y0) / d, ny = (x1 - x0) / d, h = width(i / N) / 2;
    L.push([mid[i][0] + nx * h, mid[i][1] + ny * h]); R.push([mid[i][0] - nx * h, mid[i][1] - ny * h]);
  }
  const pt = (p) => `${f(p[0])} ${f(p[1])}`, cap = (i) => { const h = width(i / N) / 2, [x, y] = mid[i]; return `M${f(x - h)} ${f(y)}a${f(h)} ${f(h)} 0 1 0 ${f(2 * h)} 0a${f(h)} ${f(h)} 0 1 0 ${f(-2 * h)} 0Z`; };
  return `M${L.map(pt).join('L')}L${R.slice().reverse().map(pt).join('L')}Z${cap(0)}${cap(N)}`;
}

// A four-point spark: long vertical and horizontal rays with a pinched waist.
function spark(cx, cy, r, waist = 0.16) {
  const p = [];
  for (let i = 0; i < 8; i++) { const a = (i * Math.PI) / 4 - Math.PI / 2, d = i % 2 ? r * waist : (i % 4 ? r * 0.72 : r); p.push(`${f(cx + Math.cos(a) * d)} ${f(cy + Math.sin(a) * d)}`); }
  return `M${p.join('L')}Z`;
}

// The scene, back to front. The summit of the front dune is where the stroke ends and the spark sits.
const SUMMIT = [404, 590];
const RIDGE = [[452, 1080], [300, 900], [520, 730], SUMMIT];            // the ridge line, from the viewer up to the summit
const FAR = 'M-10 652C150 604 300 610 470 640C640 668 820 610 1034 578V1034H-10Z';
const MID = 'M300 770C450 716 610 586 770 572C880 562 960 632 1034 668V1034H300Z';
const FRONT_LIT = `M${SUMMIT[0]} ${SUMMIT[1]}C560 640 780 790 1034 880V1034H452C300 900 520 730 ${SUMMIT[0]} ${SUMMIT[1]}Z`;
const FRONT_SHADE = `M-10 836C130 780 290 640 ${SUMMIT[0]} ${SUMMIT[1]}C520 730 300 900 452 1080H-10Z`;

const PALETTES = {
  // Dawn: the sky still night at the top, the sun half up behind the dunes.
  light: { sky: ['#141a44', '#3d2a66', '#93406d', '#e2634e', '#f79a52', '#ffd08f'], sun: '#fff3d6', bloom: '#ffb765', haze: '#ffb27a',
    far: ['#eda67a', '#b9664a'], mid: ['#ef9459', '#a3421f'], lit: ['#ffc27c', '#ec7b3c', '#b04521', '#6e2812'], shade: ['#2a1020', '#6a2a18'], ink: '#fff6df' },
  // Night, just before: the same desert under a dim sky, the light trail still bright.
  dark: { sky: ['#04061a', '#0d1236', '#2a1d4d', '#5a2c4f', '#8f4347', '#c0714d'], sun: '#ffe2b4', bloom: '#d9774a', haze: '#a55a48',
    far: ['#7c4a4c', '#4f2c33'], mid: ['#8a4631', '#48211b'], lit: ['#c9774a', '#93482b', '#5c2818', '#34140c'], shade: ['#0c0510', '#30130d'], ink: '#fff6df' },
};

// kind: 'light' (dawn), 'dark' (the night version, for iOS dark icons) or 'tinted' (grey levels on a clear
// background, which iOS colours). rounded: the web icon carries its own corners.
// The look is a grainy photograph, not a drawing: soft gradients, haze between the dunes, a blooming sun,
// the stroke as a trail of light, and film grain over all of it.
export function iconSvg({ kind = 'light', rounded = false } = {}) {
  const tinted = kind === 'tinted', c = PALETTES[tinted ? 'light' : kind];
  const grad = (id, stops, x1, y1, x2, y2) => `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops.map((col, i) => `<stop offset="${f(i / (stops.length - 1))}" stop-color="${col}"/>`).join('')}</linearGradient>`;
  const trail = (w) => stroke(RIDGE, (t) => w * (1 - 0.8 * Math.pow(t, 0.85)) * (0.55 + 0.45 * Math.min(1, t / 0.12)));
  const flare = spark(SUMMIT[0], SUMMIT[1] - 4, 84, 0.1);
  const clip = rounded ? `<clipPath id="clip"><rect width="${S}" height="${S}" rx="228"/></clipPath>` : '';
  if (tinted) {
    // Grey levels only: the sun, three dunes and the trail, lightest where the eye should go.
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}"><defs>${clip}
<linearGradient id="tl" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#9a9a9a"/><stop offset="1" stop-color="#4a4a4a"/></linearGradient>
<linearGradient id="ts" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2c2c2c"/><stop offset="1" stop-color="#454545"/></linearGradient></defs><g${rounded ? ' clip-path="url(#clip)"' : ''}>
<circle cx="668" cy="548" r="158" fill="#fff" opacity=".5"/><path d="${FAR}" fill="#8c8c8c"/><path d="${MID}" fill="#707070"/><path d="${FRONT_LIT}" fill="url(#tl)"/><path d="${FRONT_SHADE}" fill="url(#ts)"/>
<path d="${trail(46)}" fill="#fff"/><path d="${flare}" fill="#fff"/></g></svg>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
<defs>
  ${grad('sky', c.sky, 0, 0, 0, 700)}
  ${grad('far', c.far, 0, 590, 0, 900)}
  ${grad('mid', c.mid, 560, 560, 900, 1000)}
  ${grad('lit', c.lit, 430, 600, 900, 1060)}
  ${grad('shade', c.shade, 400, 600, 0, 1100)}
  <radialGradient id="sun"><stop offset="0" stop-color="#fff"/><stop offset=".55" stop-color="${c.sun}"/><stop offset="1" stop-color="${c.sun}" stop-opacity="0"/></radialGradient>
  <radialGradient id="bloom"><stop offset="0" stop-color="${c.bloom}" stop-opacity=".95"/><stop offset=".4" stop-color="${c.bloom}" stop-opacity=".4"/><stop offset="1" stop-color="${c.bloom}" stop-opacity="0"/></radialGradient>
  <linearGradient id="haze" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.haze}" stop-opacity="0"/><stop offset=".38" stop-color="${c.haze}" stop-opacity=".42"/><stop offset="1" stop-color="${c.haze}" stop-opacity="0"/></linearGradient>
  <radialGradient id="halo"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".25" stop-color="${c.ink}" stop-opacity=".5"/><stop offset="1" stop-color="${c.ink}" stop-opacity="0"/></radialGradient>
  <radialGradient id="vignette" cx=".5" cy=".46" r=".78"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#1a0a14" stop-opacity=".62"/></radialGradient>
  <filter id="b2"><feGaussianBlur stdDeviation="2"/></filter>
  <filter id="b5" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="5"/></filter>
  <filter id="b10" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="10"/></filter>
  <filter id="b22" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="22"/></filter>
  <!-- Film grain: a fine layer and a coarse one, so it still shows when the icon is small. -->
  <filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="7"/><feColorMatrix values="0 0 0 0 .5  0 0 0 0 .5  0 0 0 0 .5  0 0 0 -2.2 1.6"/><feComposite in2="SourceGraphic" operator="in"/></filter>
  <filter id="grain2" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".5" numOctaves="2" seed="3"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="2.4" intercept="-.7"/><feFuncG type="linear" slope="2.4" intercept="-.7"/><feFuncB type="linear" slope="2.4" intercept="-.7"/><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter>
  <filter id="speck" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="1" seed="11"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncR type="linear" slope="3" intercept="-1"/><feFuncG type="linear" slope="3" intercept="-1"/><feFuncB type="linear" slope="3" intercept="-1"/><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter>
  ${clip}
</defs>
<g${rounded ? ' clip-path="url(#clip)"' : ''}>
  <rect width="${S}" height="${S}" fill="url(#sky)"/>
  <circle cx="668" cy="560" r="520" fill="url(#bloom)"/>
  <circle cx="668" cy="548" r="190" fill="url(#sun)" filter="url(#b5)"/>
  <g filter="url(#b10)"><path d="${FAR}" fill="url(#far)"/></g>
  <rect y="520" width="${S}" height="300" fill="url(#haze)"/>
  <g filter="url(#b5)"><path d="${MID}" fill="url(#mid)"/></g>
  <rect y="560" width="${S}" height="320" fill="url(#haze)" opacity=".45"/>
  <g filter="url(#b2)"><path d="${FRONT_LIT}" fill="url(#lit)"/><path d="${FRONT_SHADE}" fill="url(#shade)"/></g>
  <circle cx="668" cy="560" r="330" fill="url(#bloom)" opacity=".35" style="mix-blend-mode:screen"/>
  <!-- The stroke as a trail of light: a wide glow, a soft body and a bright core, then the flare at the summit. -->
  <path d="${trail(74)}" fill="${c.ink}" opacity=".5" filter="url(#b22)"/>
  <path d="${trail(46)}" fill="${c.ink}" filter="url(#b5)" opacity=".9"/>
  <path d="${trail(26)}" fill="#fff" filter="url(#b2)"/>
  <circle cx="${SUMMIT[0]}" cy="${SUMMIT[1] - 4}" r="150" fill="url(#halo)"/>
  <path d="${flare}" fill="#fff" filter="url(#b2)"/>
  <rect width="${S}" height="${S}" fill="url(#vignette)"/>
  <rect width="${S}" height="${S}" filter="url(#grain2)" opacity=".5" style="mix-blend-mode:soft-light"/>
  <rect width="${S}" height="${S}" filter="url(#speck)" opacity=".34" style="mix-blend-mode:overlay"/>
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
