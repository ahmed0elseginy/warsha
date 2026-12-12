import { createHash } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { NodeTls } from './tls.js';

export interface SetupInfo {
  port: number;
  tls: NodeTls;
}

/** Served over HTTPS so the setup page can tell whether this phone trusts the node yet. */
export const TRUST_PROBE_PATH = '/trusted.svg';
export const TRUST_PROBE = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>';

const esc = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function uuidFrom(seed: string): string {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`.toUpperCase();
}

/** An unsigned configuration profile that holds only the node's certificate authority. */
export function mobileConfig(tls: NodeTls): string {
  const id = tls.caFingerprint.replace(/:/g, '').slice(0, 16).toLowerCase();
  const name = esc(tls.caName);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PayloadContent</key><array><dict>
<key>PayloadCertificateFileName</key><string>warsha.cer</string>
<key>PayloadContent</key><data>${tls.caDer.toString('base64')}</data>
<key>PayloadDescription</key><string>Lets this device reach Warsha on your own network.</string>
<key>PayloadDisplayName</key><string>${name}</string>
<key>PayloadIdentifier</key><string>warsha.ca.${id}</string>
<key>PayloadType</key><string>com.apple.security.root</string>
<key>PayloadUUID</key><string>${uuidFrom(`ca:${tls.caFingerprint}`)}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></array>
<key>PayloadDisplayName</key><string>${name}</string>
<key>PayloadIdentifier</key><string>warsha.profile.${id}</string>
<key>PayloadType</key><string>Configuration</string>
<key>PayloadUUID</key><string>${uuidFrom(`profile:${tls.caFingerprint}`)}</string>
<key>PayloadVersion</key><integer>1</integer>
</dict></plist>
`;
}

const TEXT = {
  en: {
    dir: 'ltr',
    title: 'Trust this computer',
    lead: 'Your phone needs this once. After it, Warsha on {name} opens over your Wi-Fi with a secure connection, and can send you notifications.',
    check: 'Before you install, check that this matches the fingerprint on the computer, under Devices',
    iphone: 'iPhone or iPad',
    iphone_get: 'Download the profile',
    iphone_steps: ['Open Settings and tap “Profile Downloaded”, then Install.', 'Go to Settings → General → About → Certificate Trust Settings and turn on “{name}”.', 'Come back to this page.'],
    android: 'Android',
    android_get: 'Download the certificate',
    android_steps: ['Open Settings and search for “CA certificate”. It is usually under Security → More security settings → Encryption and credentials → Install a certificate.', 'Choose CA certificate, tap Install anyway, and pick the warsha.crt file you downloaded. Android asks for a screen lock if the phone has none.', 'Close the browser fully (swipe it away from recent apps), open it again, and come back to this page. Browsers remember an untrusted address until they restart.'],
    other: 'On another computer, add the same certificate to its trusted authorities.',
    checking: 'Checking whether this phone trusts the computer…',
    trusted: 'This phone trusts the computer.',
    untrusted: 'Not trusted yet. Follow the steps above, then reload this page.',
    open: 'Open Warsha',
    limits: 'This certificate can only vouch for addresses on private networks. It cannot be used to pose as any website on the internet.',
  },
  ar: {
    dir: 'rtl',
    title: 'ثق بهذا الحاسوب',
    lead: 'يحتاج هاتفك إلى هذا مرة واحدة. بعدها تفتح ورشة على {name} عبر شبكة Wi-Fi باتصال آمن، ويمكنها أن ترسل إليك الإشعارات.',
    check: 'قبل التثبيت، تأكد أن هذه البصمة تطابق ما يظهر على الحاسوب في صفحة الأجهزة',
    iphone: 'آيفون أو آيباد',
    iphone_get: 'نزّل ملف التعريف',
    iphone_steps: ['افتح الإعدادات واضغط «تم تنزيل ملف التعريف»، ثم تثبيت.', 'اذهب إلى الإعدادات ← عام ← حول ← إعدادات الثقة بالشهادات، وفعّل «{name}».', 'ارجع إلى هذه الصفحة.'],
    android: 'أندرويد',
    android_get: 'نزّل الشهادة',
    android_steps: ['افتح الإعدادات وابحث عن «شهادة CA». تجدها عادةً في الأمان ← إعدادات أمان إضافية ← التشفير وبيانات الاعتماد ← تثبيت شهادة.', 'اختر شهادة CA، واضغط «التثبيت على أي حال»، ثم اختر ملف warsha.crt الذي نزّلته. يطلب أندرويد قفلًا للشاشة إن لم يكن للهاتف قفل.', 'أغلق المتصفح تمامًا (اسحبه من التطبيقات الأخيرة)، ثم افتحه وارجع إلى هذه الصفحة. يتذكّر المتصفح العنوان غير الموثوق حتى يُعاد تشغيله.'],
    other: 'على حاسوب آخر، أضف الشهادة نفسها إلى الجهات الموثوقة فيه.',
    checking: 'نتحقق مما إذا كان هذا الهاتف يثق بالحاسوب…',
    trusted: 'هذا الهاتف يثق بالحاسوب.',
    untrusted: 'لا يثق به بعد. اتبع الخطوات أعلاه، ثم أعد تحميل هذه الصفحة.',
    open: 'افتح ورشة',
    limits: 'لا تشهد هذه الشهادة إلا لعناوين الشبكات الخاصة، ولا يمكن استخدامها لانتحال أي موقع على الإنترنت.',
  },
} as const;

const CSS = `
:root{color-scheme:light dark;--bg:#FBF8F1;--card:#fff;--ink:#1A1320;--muted:#5E5566;--line:rgba(26,19,32,.12);--accent:#E8A317;--ok:#2F7D4F}
@media (prefers-color-scheme:dark){:root{--bg:#16121A;--card:#211B26;--ink:#F3EEF6;--muted:#B3A9BB;--line:rgba(243,238,246,.14);--ok:#6CC08E}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:400 15px/22px system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans Arabic",sans-serif}
main{max-width:520px;margin:0 auto;padding:32px 20px 48px;display:grid;gap:20px}
h1{font-size:24px;line-height:32px;font-weight:500;margin:0}h2{font-size:16px;line-height:24px;font-weight:500;margin:0}p{margin:0}.head{display:grid;gap:8px}
.lead,.note{color:var(--muted)}.note{font-size:13px;line-height:20px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:20px;display:grid;gap:12px}
ol{margin:0;padding-inline-start:20px;display:grid;gap:6px}
.fp{font:500 12px/18px ui-monospace,"JetBrains Mono",monospace;direction:ltr;text-align:left;word-break:break-all;background:rgba(127,127,127,.1);border-radius:8px;padding:10px 12px}
.btn{display:inline-flex;justify-content:center;align-items:center;min-height:44px;padding:0 18px;border-radius:10px;border:1px solid var(--line);color:var(--ink);text-decoration:none;font-weight:500;background:var(--card)}
.btn.primary{background:var(--accent);border-color:transparent;color:#1A1320}
#status{display:flex;gap:10px;align-items:center}#status i{width:8px;height:8px;border-radius:50%;background:var(--muted);flex:none}
#status.ok i{background:var(--ok)}[hidden]{display:none!important}
`;

const SCRIPT = `
const status=document.getElementById('status'),open=document.getElementById('open'),probe=new Image();
const t=JSON.parse(document.getElementById('t').textContent);
probe.onload=()=>{status.className='ok';status.querySelector('span').textContent=t.trusted;open.hidden=false};
probe.onerror=()=>{status.querySelector('span').textContent=t.untrusted};
probe.src=open.href.replace(/\\/$/,'')+'${TRUST_PROBE_PATH}?'+Date.now();
`;

function page(lang: 'en' | 'ar', info: SetupInfo, host: string): string {
  const t = TEXT[lang];
  const name = esc(info.tls.caName);
  const fill = (s: string): string => esc(s).replace('{name}', name);
  const steps = (list: readonly string[]): string => `<ol>${list.map((s) => `<li>${fill(s)}</li>`).join('')}</ol>`;
  return `<!doctype html>
<html lang="${lang}" dir="${t.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t.title)}</title><link rel="stylesheet" href="/setup.css"></head>
<body><main>
<div class="head"><h1>${esc(t.title)}</h1><p class="lead">${fill(t.lead)}</p></div>
<div class="card"><p class="note">${esc(t.check)}</p><div class="fp">${esc(info.tls.caFingerprint)}</div></div>
<div class="card"><h2>${esc(t.iphone)}</h2><a class="btn" href="/warsha.mobileconfig">${esc(t.iphone_get)}</a>${steps(t.iphone_steps)}</div>
<div class="card"><h2>${esc(t.android)}</h2><a class="btn" href="/warsha.crt" download="warsha.crt">${esc(t.android_get)}</a>${steps(t.android_steps)}</div>
<p class="note">${esc(t.other)}</p>
<div class="card"><div id="status"><i></i><span>${esc(t.checking)}</span></div><a id="open" class="btn primary" href="https://${esc(host)}/" hidden>${esc(t.open)}</a></div>
<p class="note">${esc(t.limits)}</p>
</main>
<script type="application/json" id="t">${JSON.stringify({ trusted: t.trusted, untrusted: t.untrusted }).replace(/</g, '\\u003c')}</script>
<script src="/setup.js"></script></body></html>`;
}

/**
 * The plain HTTP side of the network port. It holds nothing secret: the certificate is
 * public, and a phone checks its fingerprint against the computer before trusting it.
 * Every other path leads here.
 */
export function serveSetup(request: IncomingMessage, response: ServerResponse, info: SetupInfo, hostAllowed: boolean): void {
  const host = request.headers.host ?? '';
  const base = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cache-control': 'no-store',
  };
  if (!hostAllowed) {
    response.writeHead(403, { ...base, 'content-type': 'text/plain; charset=utf-8' }).end('Forbidden\n');
    return;
  }
  const path = (request.url ?? '/').split('?')[0];
  const send = (type: string, body: string | Buffer, extra: Record<string, string> = {}): void => {
    response.writeHead(200, { ...base, 'content-type': type, 'content-length': String(Buffer.byteLength(body)), ...extra });
    response.end(request.method === 'HEAD' ? undefined : body);
  };
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    response.writeHead(405, base).end();
    return;
  }
  switch (path) {
    case '/setup': {
      const lang = /^\s*ar\b/i.test(request.headers['accept-language'] ?? '') ? 'ar' : 'en';
      send('text/html; charset=utf-8', page(lang, info, host), {
        'content-security-policy': `default-src 'none'; style-src 'self'; script-src 'self'; img-src https://${host}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
      return;
    }
    case '/setup.css':
      send('text/css; charset=utf-8', CSS);
      return;
    case '/setup.js':
      send('text/javascript; charset=utf-8', SCRIPT);
      return;
    case '/warsha.crt':
      send('application/x-x509-ca-cert', info.tls.caDer, { 'content-disposition': 'attachment; filename="warsha.crt"' });
      return;
    case '/warsha.mobileconfig':
      send('application/x-apple-aspen-config', mobileConfig(info.tls), { 'content-disposition': 'attachment; filename="warsha.mobileconfig"' });
      return;
    default:
      response.writeHead(302, { ...base, location: '/setup' }).end();
  }
}
