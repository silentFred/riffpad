// Local HTTPS for the hub. iPad Safari only allows the microphone (and some
// other APIs) on secure origins, so the hub also serves HTTPS.
//
// On first start this makes a small local certificate authority (CA) with the
// openssl CLI, then a server certificate for every address the tablet can use.
// Install the CA on the tablet once (served at /ca.crt) and the HTTPS link is
// trusted from then on. The server certificate is remade when addresses change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { STATE_DIR, reachableAddresses } from './config.js';

const DIR = path.join(STATE_DIR, 'tls');
export const CA_CRT = path.join(DIR, 'ca.crt');
const CA_KEY = path.join(DIR, 'ca.key');
const CRT = path.join(DIR, 'server.crt');
const KEY = path.join(DIR, 'server.key');
const SANS = path.join(DIR, 'server.sans');

const openssl = (args, input) => execFileSync(process.env.RIFFPAD_OPENSSL || 'openssl', args, { stdio: ['pipe', 'pipe', 'pipe'], input });

function sanList(port) {
  const host = os.hostname();
  const ips = new Set(['127.0.0.1', ...reachableAddresses(port).map((a) => new URL(a.url).hostname)]);
  return { dns: [...new Set(['localhost', host, `${host}.local`])], ips: [...ips].sort() };
}

// Returns { key, cert } for https.createServer, or null if openssl is missing.
export function ensureTls(port) {
  try {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(CA_CRT) || !fs.existsSync(CA_KEY)) {
      openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '3650',
        '-keyout', CA_KEY, '-out', CA_CRT, '-subj', `/CN=RiffPad local CA (${os.hostname()})/O=RiffPad`,
        '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
      fs.chmodSync(CA_KEY, 0o600);
    }
    const sans = sanList(port);
    const want = JSON.stringify(sans);
    const fresh = fs.existsSync(CRT) && fs.existsSync(SANS) && fs.readFileSync(SANS, 'utf8') === want
      && Date.now() < fs.statSync(CRT).mtimeMs + 300 * 86400e3;
    if (!fresh) {
      const ext = path.join(DIR, 'server.ext');
      fs.writeFileSync(ext, [
        'basicConstraints=CA:FALSE', 'keyUsage=critical,digitalSignature,keyEncipherment', 'extendedKeyUsage=serverAuth',
        'subjectAltName=' + [...sans.dns.map((d) => `DNS:${d}`), ...sans.ips.map((i) => `IP:${i}`)].join(','),
      ].join('\n'));
      const csr = path.join(DIR, 'server.csr');
      openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-keyout', KEY, '-out', csr, '-subj', `/CN=${os.hostname()}/O=RiffPad`]);
      // Apple requires TLS server certificates to be valid for 825 days or fewer.
      openssl(['x509', '-req', '-in', csr, '-CA', CA_CRT, '-CAkey', CA_KEY, '-CAcreateserial', '-days', '397', '-sha256', '-extfile', ext, '-out', CRT]);
      fs.chmodSync(KEY, 0o600);
      fs.writeFileSync(SANS, want);
    }
    return { key: fs.readFileSync(KEY), cert: fs.readFileSync(CRT) };
  } catch (e) {
    console.error(`riffpad: HTTPS disabled (${e.message.split('\n')[0]}). Install openssl to enable the microphone on the tablet.`);
    return null;
  }
}
