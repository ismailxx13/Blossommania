// Moderation helpers for the Blossom server: AI content check + alert emails. Zero dependencies (Node 18+).
//
// Environment variables (all optional; the server runs without them, it just skips that feature):
//   OPENAI_API_KEY      AI check of chart text and background images (OpenAI moderation endpoint, free to use)
//   RESEND_API_KEY      sends alert emails through Resend (free plan: sign up with the SAME address you want alerts at)
//   ALERT_EMAIL         where alerts go (default blossommaniagame@gmail.com)
//   ALERT_FROM          sender shown on alerts (default "Blossom <onboarding@resend.dev>")
//   DISCORD_WEBHOOK_URL optional extra: also post alerts to a Discord channel
//   SITE_URL            your game's address, used in links inside alerts
//   (for tests only)    OPENAI_MOD_URL, RESEND_URL

const ALERT_TO = process.env.ALERT_EMAIL || 'blossommaniagame@gmail.com';
const ALERT_FROM = process.env.ALERT_FROM || 'Blossom <onboarding@resend.dev>';
const SITE = (process.env.SITE_URL || 'https://blossommaniapage.netlify.app').replace(/\/+$/, '');
const RESEND_URL = process.env.RESEND_URL || 'https://api.resend.com/emails';
const OPENAI_URL = process.env.OPENAI_MOD_URL || 'https://api.openai.com/v1/moderations';

async function postJSON(url, headers, body, ms) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 10000);
  try {
    const r = await fetch(url, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    return { ok: r.ok, status: r.status, j };
  } finally { clearTimeout(t); }
}

// ---------- alerts (never more than 30 an hour, so a flood of reports cannot flood your inbox) ----------
let sent = [];
let throttledNoted = false;
async function sendAlert(subject, text) {
  const now = Date.now();
  sent = sent.filter(t => now - t < 36e5);
  if (sent.length >= 30) {
    if (!throttledNoted) { throttledNoted = true; subject = '[Blossom] Many alerts: further emails paused for an hour'; text = 'Lots of reports are coming in. Open the review page: ' + SITE + '/admin.html'; }
    else return false;
  } else throttledNoted = false;
  sent.push(now);
  const clean = s => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, 5000);
  subject = clean(subject).replace(/[\r\n]+/g, ' ').slice(0, 150); text = clean(text);
  let delivered = false;
  if (process.env.RESEND_API_KEY) {
    try {
      const r = await postJSON(RESEND_URL, { Authorization: 'Bearer ' + process.env.RESEND_API_KEY },
        { from: ALERT_FROM, to: [ALERT_TO], subject, text });
      if (r.ok) delivered = true; else console.error('Alert email failed:', r.status, JSON.stringify(r.j).slice(0, 300));
    } catch (e) { console.error('Alert email failed:', e.message); }
  }
  if (process.env.DISCORD_WEBHOOK_URL) {
    try {
      const r = await postJSON(process.env.DISCORD_WEBHOOK_URL, {}, { content: ('**' + subject + '**\n' + text).slice(0, 1900) });
      if (r.ok || r.status === 204) delivered = true;
    } catch (e) { console.error('Discord alert failed:', e.message); }
  }
  if (!delivered) console.log('[ALERT not delivered: set RESEND_API_KEY]\n' + subject + '\n' + text);
  return delivered;
}

// ---------- AI content check ----------
// Returns { skipped:true } when there is no key or the service is down (the chart is then published
// as normal and relies on player reports), otherwise { flagged, cats:[...], minors:boolean }.
async function check(input) {
  if (!process.env.OPENAI_API_KEY) return { skipped: true };
  try {
    const r = await postJSON(OPENAI_URL, { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
      { model: 'omni-moderation-latest', input }, 12000);
    if (!r.ok || !r.j || !Array.isArray(r.j.results)) { console.error('Moderation check failed:', r.status); return { skipped: true }; }
    const cats = new Set();
    for (const res of r.j.results) if (res.flagged) for (const [k, v] of Object.entries(res.categories || {})) if (v) cats.add(k);
    return { flagged: r.j.results.some(x => x.flagged), cats: [...cats], minors: cats.has('sexual/minors') };
  } catch (e) { console.error('Moderation check failed:', e.message); return { skipped: true }; }
}
const checkText = s => (String(s).trim() ? check(String(s).slice(0, 2000)) : Promise.resolve({ skipped: true }));
const checkImage = (buf, type) => check([{ type: 'image_url', image_url: { url: 'data:' + type + ';base64,' + buf.toString('base64') } }]);

module.exports = { sendAlert, checkText, checkImage, SITE, ALERT_TO };
