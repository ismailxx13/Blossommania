# Blossom moderation: setup (about 15 minutes)

What you get: AI check on shared charts, a Report button, auto-hide after 3 reports, an admin review page,
email alerts to blossommaniagame@gmail.com, and Terms of Service.

## 1. Put the new files online
- **Server (GitHub -> Render):** replace `server.js`, add the new `mod.js`, keep `package.json`. Render redeploys by itself.
- **Game + pages (Netlify):** drop the `blossommaniapage-site` folder on your Netlify site. It contains
  `index.html` (the game), `admin.html` (review page), `terms.html`, and `download/` (landing page + apk).

## 2. Environment variables on Render (Environment tab)
| Name | Value |
|---|---|
| `ADMIN_PASSWORD` | A NEW long password for the "ismail" account. Do not reuse the old one, and never put it in the code. Setting this also stops anyone else from taking the name "ismail". |
| `OPENAI_API_KEY` | From platform.openai.com > API keys. The moderation endpoint is free. Without it, the AI check is skipped (reports still work). |
| `RESEND_API_KEY` | From resend.com. **Sign up with blossommaniagame@gmail.com**: on the free plan without your own domain, Resend can only email the address you registered with. |
| `ALERT_EMAIL` | optional, defaults to blossommaniagame@gmail.com |
| `DISCORD_WEBHOOK_URL` | optional: also post alerts to a Discord channel |
| `SITE_URL` | optional, defaults to https://blossommaniapage.netlify.app |

Keep the persistent disk (`DATA_DIR=/data`): reports, bans and charts are stored there.

## 3. Check it works
1. Open https://blossommaniapage.netlify.app/admin.html and sign in as `ismail`.
2. The status line should say AI check ON and Email alerts ON. Press **Send a test alert** and look for the email (check spam once).
3. In the game, sign out and back in as `ismail` so the game knows you are the admin (shows delete buttons and the moderation link in Options).

## How it works
- **Share a chart:** its title/artist/difficulty/creator name and its background image go to OpenAI's moderation check. If flagged, the chart is hidden and you get an email. Song audio is not scanned.
- **Report:** signed-in players can report a chart (flag button on each card) or a player (button on their profile). One report per player per target, 10 per hour. 3 different players reporting a chart hides it and emails you. Your inbox is capped at 30 alerts an hour.
- **Review:** `admin.html` lists hidden/reported charts and reported or banned players. Approve puts a chart back, Delete removes it, Ban signs the player out, hides their charts and removes them from Players. Backgrounds are blurred until you tap them.
- **Admin rules** are enforced by the server. Only the account named by `ADMIN_USER` (default `ismail`) can delete other people's charts or ban anyone.
- **Worst case:** if the AI flags a background as sexual content involving minors, the image is moved to `quarantine/` on the disk, never served, and you get an URGENT email. Do not open or forward it. Report it to the NCMEC CyberTipline (report.cybertip.org, USA) or your country's hotline, and keep the file until they tell you otherwise.
- **Terms:** new accounts must agree when they sign up, and existing players agree the first time they share a chart. Players on an old version of the game (or the old apk) must refresh or update before they can share.

## Also in this version
- Global ranking: `GET /api/rankings` (top 50 players by pp, plus your rank) and `rank` on every public profile.
- Security fixes: chart-id collisions can no longer overwrite someone else's chart; passwords are hashed without blocking the server and capped at 128 characters; wrong-password lockout; max 8 new accounts per network per day; usernames are 3-16 letters/numbers/space/_ . -; uploads must be a real image/audio file; backgrounds are not public until the AI scan finishes; cloud backups are stored as separate files (6 MB cap); oversized requests get a clean 413; the server no longer crashes on unexpected errors.
