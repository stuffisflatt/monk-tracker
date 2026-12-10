# Monk Mode: setup guide (plain language)

Everything here is free: no card, no App Store.

## How it works
- The app lives on your iPhone. Everything you tap is saved on the phone instantly, even in airplane mode.
- When you're online, it syncs with Notion: the **Monk Mode** page holds **Monk Log** (one row per day) and **Monk Tasks**.
- A tiny free "middleman" on Cloudflare keeps your Notion key secret. The app never sees it.

## One-time setup (about 20 minutes)

### 1. Make a Notion key ("integration")
1. Open https://www.notion.so/profile/integrations and click **New integration**.
2. Name it `Monk app`, pick your workspace, type **Internal**, then save.
3. Copy the **Internal Integration Secret**. Keep it private and never paste it into a chat.
4. In Notion, open the **Monk Mode** page → `•••` (top right) → **Connections** → add `Monk app`.
   This gives the key access to both databases inside the page.

### 2. Make a free Cloudflare account
Sign up at https://dash.cloudflare.com/sign-up (free plan, no card needed).

### 3. Put the app online
On the computer, open PowerShell in this folder (`D:\monk-tracker`) and run these one at a time:

```powershell
npm install
```
```powershell
npx wrangler login
```
(A browser window opens. Click **Allow**.)

```powershell
npx wrangler secret put NOTION_TOKEN
```
(Paste the Notion secret from step 1 and press Enter. It is stored only at Cloudflare.)

```powershell
npx wrangler secret put APP_PASSCODE
```
(Type a passcode you'll remember, e.g. 6+ characters. You'll type the same one into the app once.)

```powershell
npm run deploy
```
At the end it prints your address, like `https://monk-tracker.<your-name>.workers.dev`.

### 4. Install on the iPhone
1. Open that address in **Safari**.
2. Tap **Share** → **Add to Home Screen** → **Add**.
3. From now on, **open it only from the home-screen icon.** Safari keeps a separate copy of your data.
4. In the app: **Setup** → **Notion** → type your passcode. It shows "Synced 09:41" when it works.
5. In **Setup**, set your wake target, bedtime target and planned off day.

## Everyday use
- **Morning:** open the Morning card and fill in bedtime, wake time and yesterday's screen time. For screen time, type digits: 312 means 3h 12m. A filled card shrinks to one line, and you can tap it to change something.
- **During the day:** tick tasks. Tap a task to set its deep work length (30–120 min), move it to tomorrow, or delete it.
- **At your hard stop, before screens off:** in the Evening card, enter movement, energy (1–10) and your sharpest block. Then tap › to go to tomorrow and add tomorrow's top 3.
- **Weekly review (5 min):** open the **Week** tab, read it, tap **Copy 7 days** and paste into Claude.

## If something goes wrong
- Your data is always safe on the phone. Sync problems just mean "waiting".
- Tap the grey text at the top right to see the sync message or retry.
- New phone? Install the app and enter the passcode. Your days and tasks come back from Notion by themselves. Custom trackers, routine and settings come back from **Setup → Load backup**, so tap **Save backup** now and then.

## Changing the app later
Edit the files, then run `npm run deploy`. Phones pick up the new version the next time the app opens while online. Nothing needs bumping.

## Files
- `public/` is the app itself (`app.js` holds the logic, `styles.css` the look).
- `worker/index.js` is the Notion middleman.
- `scripts/serve.js` is a local preview with a fake Notion (passcode `test`); nothing leaves the computer.
