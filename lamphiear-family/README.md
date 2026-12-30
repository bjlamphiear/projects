# LamphiearFamily.com

The family's front door. One small app serves three pages, and Caddy puts everything on HTTPS:

| URL | What |
|---|---|
| `https://lamphiearfamily.com` | Homepage with links to everything (edit `site/config/links.json`) |
| `https://lamphiearfamily.com/chickens/` | Live coop cam: feed the hens, lights, sensors, hen profiles |
| `https://cam.lamphiearfamily.com` | Coop video streams (go2rtc, optional) |
| `https://lamphiearfamily.com/squares/` | Super Bowl squares boards |
| `https://photos.lamphiearfamily.com` | Immich |
| `https://movies.lamphiearfamily.com` | Jellyfin |
| `wildlandfirecommunity.org` and its subdomains | Redirect to the matching new address |

```
lamphiear-family/
├── docker-compose.yml       # site + Caddy
├── Caddyfile                # domains, subdomains, old-domain redirects
├── go2rtc.yaml              # coop cameras (optional)
├── .env.example             # copy to .env
├── site/                    # Node app (homepage, chickens, squares)
│   ├── config/links.json    # homepage links: edit this
│   ├── config/coop.json     # coop location, cameras, feeding rules
│   ├── config/hens.json     # your hens (photos go in config/hens/)
│   └── public/              # the pages
└── esp32/coop_sensor/       # Arduino sketch for the coop
```

---

## 1. Move to the new domain (Namecheap)

1. **Buy `lamphiearfamily.com`** on Namecheap if you haven't yet. Capital letters don't matter in domains, so `LamphiearFamily.com` and `lamphiearfamily.com` are the same name.
2. In Namecheap, open **Domain List → lamphiearfamily.com → Manage → Advanced DNS** and add:

   | Type | Host | Value |
   |---|---|---|
   | A Record | `@` | your home's public IP |
   | A Record | `*` | your home's public IP |
   | CNAME | `www` | `lamphiearfamily.com.` |

   The `*` record means any new subdomain (`photos.`, `movies.`, and later ones) works without another DNS change.
3. **If your home IP changes** (most home internet does): copy however `wildlandfirecommunity.org` is kept updated today. With Namecheap Dynamic DNS, turn it on for the new domain under **Advanced DNS → Dynamic DNS**. Then add the new domain to your updater (ddclient, your router, or the Namecheap DDNS client) for hosts `@` and `*`.
4. **Keep the old domain's DNS records** for now, so old links keep working through the redirects in the `Caddyfile`. Make sure every old subdomain you used is listed there. You can let `wildlandfirecommunity.org` expire once nobody uses it anymore.
5. **Tell each app its new address:**
   - **Immich:** Administration → Settings → Server Settings → **External Domain** = `https://photos.lamphiearfamily.com`. Then update the server URL in the phone app.
   - **Jellyfin:** Dashboard → Networking: update any *Published Server URIs* or known-proxy settings that mention the old domain. Then update the server address in apps and TVs.

> **Already using Nginx Proxy Manager, Traefik, or Cloudflare Tunnel?** Then skip the `caddy` service. Run only `site` (`docker compose up -d site`) and add proxy hosts in the tool you already use: `lamphiearfamily.com → <server>:3000`, `photos.… → Immich`, `movies.… → Jellyfin`. Only one program can own ports 80/443.

## 2a. Deploy on the home server (existing edge Caddy)

The Ubuntu VM already runs its own Caddy (the edge stack) on port 443, and `zwavejs` uses port 3000. So the site runs on its own, without the bundled Caddy, and joins the edge Caddy's Docker network:

```bash
ssh bl@192.168.1.81
cd /home/bl/docker
git clone -b claude/brave-fermi-a2n4vw https://github.com/bjlamphiear/projects.git lamphiear-family-repo
cd lamphiear-family-repo/lamphiear-family
bash deploy/setup-server.sh      # makes .env, starts the site on port 3010, prints the Caddy block
```

Then append `deploy/Caddyfile.family-site` to `/home/bl/docker/edge/caddy/Caddyfile` (back it up first), then validate and reload. It's one `import edge …` line, so it gets the same protections as the other sites.

**Later updates:** `git pull && docker compose up -d --build site`

## 2b. Run it on a fresh server (bundled Caddy)

On the server (with Docker installed):

```bash
git clone <this repo> && cd projects/lamphiear-family
cp .env.example .env
nano .env                       # set ACME_EMAIL, ADMIN_PASSWORD, COOP_API_KEY, upstream ports
docker compose --profile proxy up -d --build   # site + bundled Caddy
```

Forward ports **80 and 443** on your router to this server. Caddy gets the certificates by itself on first start; watch with `docker compose logs -f caddy`.

**Homepage:** one long flight coming in to land. It starts at cruising altitude with the family photo in a plane window (`site/public/img/family.webp`; replace that file and `family-640.webp` to change it). As you scroll, an altimeter counts down through the clouds, balloons and birds, and each place you can go is a stop on the way down to touchdown at home. The places come from `tiles` in `site/config/links.json` (name, description, url, icon, color), shown in the order listed. A tile with an empty `"url"` shows as **Coming soon**; Cookbook and Groceries start that way. Edit the file and refresh the page; no restart is needed. For a new app that needs its own subdomain, also add a block to `Caddyfile`, then run `docker compose restart caddy`.

**Back up:** the `site_data` Docker volume holds the squares boards, coop history, feed ledger and egg log.

## 3. Chicken coop page

> **Right now the coop page is in "coming soon" mode.** In `config/coop.json`, `cameras` is empty and `feeding`/`lights` are disabled, and `config/hens.json` is empty, so nothing real is connected or exposed. The page shows friendly placeholders until you're ready.

An interactive coop page, inspired by live chicken cams like bradycoop.com:

- **Live cameras** with a tab for each camera (the run, inside the coop, the nest box…).
- **FEED 'EM!** drops real treats through a servo on the ESP32. The limits are set in `config/coop.json`:
  - only between sunrise and sunset at the coop's location
  - a wait between feeds
  - a daily limit per person
  - a daily limit for the whole flock
  - an optional **family code**, so only family can feed
- **💡 Lights!** turns the coop light on for a few seconds.
- **Feed counter, recent feeds and the Hall of Feed:** who fed the ladies most this month and all time.
- **Coop conditions:** temperature, humidity, door and more, with a chart (24 hours, 3 days or 7 days).
- **Meet the ladies:** a card for each hen (photo, breed, egg color, bio), plus a **laying ladder**. You log eggs from the page in Admin mode with one tap per hen.

The buttons only work while the ESP32 is online. The page shows "Coop online" or "Coop offline".

### Set it up

1. **`site/config/coop.json`:** set the coop's `lat`/`lon` and `timezone` (they're used for sunrise and sunset), the feeding limits, and `familyCode` if you want one.
2. **`site/config/hens.json`:** replace the example hens with yours. Put photos in `site/config/hens/` and set `"photo": "pepper.jpg"`.
3. **ESP32:** flash `esp32/coop_sensor/coop_sensor.ino`. It sends sensor readings every 5 minutes and checks with the server every 2 seconds for feed and light jobs. Set your Wi-Fi, the server's LAN IP and `COOP_API_KEY`. The top of the file shows the wiring:
   - DHT22 → GPIO 4
   - door reed switch → GPIO 27
   - feeder servo → GPIO 18
   - light relay → GPIO 26
4. **Tune the feeder:** change `SERVO_OPEN` and `FEED_OPEN_MS` until one press drops the amount you want.

### Cameras

There are three camera types for `coop.json` → `cameras`:

| type | Use for | Example |
|---|---|---|
| `iframe` | Real live video through **go2rtc** (recommended) | `{"id":"run","name":"Run","type":"iframe","url":"https://cam.lamphiearfamily.com/stream.html?src=run&mode=mse"}` |
| `mjpeg` | A direct MJPEG stream URL | `{"id":"nest","name":"Nest box","type":"mjpeg","url":"https://cam.lamphiearfamily.com/api/stream.mjpeg?src=nest"}` |
| `snapshot` | Still photos an ESP32-CAM POSTs to the site (refreshes every 10 s) | `{"id":"coop","name":"Coop","type":"snapshot"}` |

**Live video:** don't point viewers straight at a camera, because a cheap camera or an ESP32-CAM chokes with more than one or two viewers. Instead:

1. Add the cameras to `go2rtc.yaml`.
2. Run `docker compose --profile cameras up -d`. go2rtc connects to each camera once and serves the stream to everyone.
3. Caddy publishes it at `cam.lamphiearfamily.com`, with only the viewer pages exposed.

An inexpensive RTSP camera (Reolink, Tapo, Amcrest…) gives far better video and night vision than an ESP32-CAM. Keep the ESP32 for the feeder, lights and sensors.

**Snapshot camera (ESP32-CAM):** POST a JPEG to `/api/coop/snapshot` with the `X-Coop-Key` header:

```cpp
camera_fb_t *fb = esp_camera_fb_get();
HTTPClient http;
http.begin("http://192.168.1.50:3000/api/coop/snapshot");
http.addHeader("Content-Type", "image/jpeg");
http.addHeader("X-Coop-Key", COOP_KEY);
http.POST(fb->buf, fb->len);
http.end();
esp_camera_fb_return(fb);
```

### Sensor fields

Any field the ESP32 sends shows up on the page. These names get friendly labels: `tempF`/`tempC`, `humidity`, `outsideTempF`, `door`, `waterLevel`, `feedLevel`, `light`, `heater`, `rssi`.

```bash
# Test without hardware:
curl -X POST http://<server-ip>:3000/api/coop/reading \
  -H "Content-Type: application/json" -H "X-Coop-Key: <COOP_API_KEY>" \
  -d '{"tempF": 41.5, "humidity": 63, "door": "Closed"}'
```

### Ideas for later

Polls and camera steering are possible additions. Chat and sign-in are below.

## Homepage promo (hot-air balloon)

A hot-air balloon for the family business that you fly past on the way down the homepage. Its basket carries the ad. It shows your ad images or videos, a title, a line of text and a button. Videos play muted, each to its end, then the next one starts; images stay 6 seconds. Videos only play while the card is on screen, and only the first one loads up front. The frame takes each ad's own shape (portrait Reels, square or landscape).

1. Put the ad files in `site/config/promo/`. Use JPG, PNG or WebP images, or MP4 (H.264) videos. Keep videos small; Meta exports are huge. To shrink one and make its poster image:
   ```
   ffmpeg -i ad.mp4 -an -vf "scale=720:-2,fps=30" -c:v libx264 -preset slow -crf 27 -movflags +faststart site/config/promo/ad.mp4
   ffmpeg -i site/config/promo/ad.mp4 -frames:v 1 -q:v 4 site/config/promo/ad.jpg
   ```
2. Edit `site/config/promo.json`: set `"enabled": true`, list the files under `media` (`{"type": "video", "file": "ad.mp4", "poster": "ad.jpg", "alt": "…"}`), and fill in `title`, `text`, `button.url` (must start with `https://`) and `color`. `afterTile` sets where it appears: 2 means after the second tile.
3. On the server, `git pull`. No restart is needed; the page reads the config each time.

Tip: add tracking to the button link, e.g. `https://yoursite.com/?utm_source=lamphiearfamily&utm_medium=homepage`, to see these visits in your analytics.

## Movies button and request ticket

The Movies & Music tile opens Moonfin at `https://movies.lamphiearfamily.com/Moonfin/Web/`. Jellyfin's Moonbase plugin serves that page: Dashboard > Plugins > Repositories, add `https://raw.githubusercontent.com/Moonfin-Client/Plugin/refs/heads/master/manifest.json`, install **Moonbase** from the Catalog, restart Jellyfin. If the page doesn't load, run the **Moonfin Startup** scheduled task once.

In `site/config/links.json`, any tile can have:
- `fallbackUrl`: used while `url` doesn't answer. The site rechecks every 5 minutes, so the button goes to Jellyfin until Moonfin is up, then switches by itself.
- `companion`: a boarding-pass ticket beside the tile (`label`, `name`, `description`, `url`, `icon`, `button`). The movies tile uses it for Seerr requests.

## The family flyover and personal pages

Each family member flies across the homepage in their own plane (drag or flick to change speed) and has a page:

- **Grown-ups:** `/bl` and `/lindz`, public. Links, business info, Venmo names and drink prices are in `site/config/people.json`. The 👑 account edits the tagline, projects, photo and album on the page itself. Their albums are family only.
- **Kids:** see the next section. On the homepage, visitors see a "Junior Co-Pilot" plane without a name or photo. Signed-in family see the real ones. "Show this name and photo on the homepage" in Edit page changes that per kid.
- **Photos:** use Change photo on each page. They are shrunk, stripped of location data and stored in the `/data` volume, never in this repo.

The Family Album (`/album/`) uses the same family list as the kids' pages. The site can't protect the Immich link itself: use a link with a random address and a password, and keep it only in `.env`.

### Live Voron (on `/bl`)

Set `VORON_URL` in `.env` to the address you open Mainsail or Fluidd at, e.g. `http://192.168.1.50`, then `docker compose up -d site`. The page shows progress and the camera, only while something is printing (`VORON_CAM_ALWAYS=1` shows it all the time). Visitors only talk to this site, never to the printer. If the picture is missing, set `VORON_CAM_PATH` to the camera's snapshot path. If progress is missing, add this server's IP to `trusted_clients` in `moonraker.conf`.

### Fantasy football (`/fantasy/`)

Edit `site/config/fantasy.json` each season: league link, commissioner's name and Venmo, and amounts.

## Family-only kids' pages (`/team/`)

One private page per kid: age, sports, games and results, season stats, height and weight, hobbies, favorites, fun facts, a live game link and their own Immich album.

**This repo is public, so never put the kids' details in it** (code, config, photos or commit messages). Everything is typed in on the page and stored on the server in the `/data` volume (`family.json`).

- Only the 👑 account (`ADMIN_EMAILS`) can edit. The shared admin password doesn't work here.
- Visitors must sign in with a Google account whose email is under "Who can see these pages". Someone added while already signed in has to sign in again. Removing someone works at once.
- **Album:** in Immich, make an album, then Share > Create link. Leave the custom URL blank so the link can't be guessed, set a password, and turn uploads off. Paste the link and password into Edit page. Photos go through the site, so family never sees the link.
- **Go live** shows a LIVE banner with the link for 4 hours, then switches itself off.

## Co-Pilot of the Month (off)

Turned off on the homepage in favor of the flyover. Set `"enabled": true` in `site/config/spotlight.json` to bring it back.

Edit `site/config/spotlight.json`; `git pull` on the server is enough. Add one entry per month to `people`, as far ahead as you like:
```json
{ "month": "2027-01", "name": "Grandma Sue", "role": "Chief Pie Officer", "photo": "sue.jpg",
  "bio": "Two or three sentences.", "venmo": "Their-Venmo-Name" }
```
Photos go in `site/config/spotlight/` (square looks best). Without a photo, `emoji` is shown. Without `venmo`, the drink buttons are hidden. The person changes on the 1st; if a month has no entry, the latest one stays. The site is public, so ask before adding someone's photo and Venmo name. Drinks and prices are under `treats`.

## Shop (`/shop/`)

Products are in `site/config/shop.json`; photos go in `site/config/shop/`. `git pull` is enough for both. Per product: `price` in dollars, `image` (file name), `options` (a choice list), `personalize` (asks for custom text), `maxQty`, and `status`:
- `available` or `made_to_order`: shows the price and an Order button
- `soon`: Coming soon. Anything without a price is also shown this way.
- `sold_out`

An order saves the buyer's name, contact and details, then offers a Venmo button for the total. Click **Admin** on the shop page to see orders and mark them Paid or Done. Venmo doesn't report back to the site, so check the payment in Venmo by its order number.

To get told about new orders, set `ORDER_WEBHOOK_URL` in `.env` to something that accepts a JSON POST, such as a Home Assistant webhook automation. It sends the order number, item, quantity, total and buyer's name.

## Family Album (`/album/`)

Shows one Immich **shared album** inside the site, in the site's sky style: grouped by month, with a full-screen viewer (swipe, arrow keys, videos play). The site fetches from Immich on the home network and passes the images through, so guests never touch Immich. Only that album's photos can be fetched, and only Immich's thumbnails/previews are served; those carry no EXIF or GPS data.

Set in `.env`, then run `docker compose up -d site`:

```
IMMICH_URL=http://192.168.1.81:2283
IMMICH_SHARE=https://photos.example.com/share/...
IMMICH_SHARE_PASSWORD=          # only if the share link has a password
```

To change what guests see, add or remove photos in that album in Immich. The page picks up changes within 5 minutes.

## Google sign-in, Chicken Chat and the Feed Ledger

On the coop page, **anyone can read the Chicken Chat**, but only people signed in with Google can post or ❤️ messages. Nobody has to be approved. When sign-in is on, **feeding also needs sign-in**: limits are per account, and feeds go on the **Feed Ledger** and **Hall of Feed** under the person's display name. These count feeds, never money.

- **What's stored:** a display name (defaults to "First L.", changeable), a bird emoji and Google's account id. No email address and no photo.
- **Chat rules:** plain text only (no HTML, no clickable links), 300 characters, one message every 3 seconds and 12 a minute per person. It keeps the last 300 messages.
- **Badges:** 👑 for the accounts in `ADMIN_EMAILS`; 🥇🥈🥉 for this month's top feeders; 🌽 with the person's all-time feed count.
- **Moderation:** sign in with an `ADMIN_EMAILS` account (or turn on Admin with the password). Hover a message to see 🗑 delete or ⛔ ban. A ban removes the person's messages and stops them signing in again. People can delete their own messages. A 👑 account is also Admin on every page, so it doesn't need the password.

### Turn it on (about 10 minutes)

1. Go to <https://console.cloud.google.com/>, create a project (e.g. "LamphiearFamily").
2. **APIs & Services → OAuth consent screen** (Google Auth Platform → Branding/Audience):
   - User type **External**. App name "Lamphiear Family", your support email, and `lamphiearfamily.com` as an authorized domain.
   - Scopes: only `openid`, `email` and `profile`, the defaults. These don't need Google's review.
   - Under **Audience**, click **Publish app**. Otherwise only the test users you list can sign in.
3. **Credentials → Create credentials → OAuth client ID → Web application.**
   - Authorized redirect URI: `https://lamphiearfamily.com/auth/google/callback`
   - Copy the **Client ID** and **Client secret**.
4. Add them to `.env` on the server (never commit `.env`), then `docker compose up -d site`:
   ```
   PUBLIC_URL=https://lamphiearfamily.com
   GOOGLE_CLIENT_ID=1234-abc.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=GOCSPX-...
   ADMIN_EMAILS=you@gmail.com
   ```

Until those are set, the chat shows "sign-in coming soon" and feeding works as before (typed name, optional family code).

## Venmo buttons ("Buy the Girls Feed", "Buy BL a Beer", squares)

The site never handles money. Each button opens Venmo with the amount and a note filled in, so on a phone it jumps straight into the Venmo app. Edit `site/config/support.json`:

- `venmo` is the Venmo username, without the @.
- `feed` is the card on the coop page and `beer` is the card on the projects page. Each has a title, a line of text, the Venmo note and up to 4 amount buttons. There's always an "Other $" box too.
- Remove a card with `"enabled": false`.

No restart is needed.

## BL's Projects (`/projects/`)

A blog-style page of what you're building. It has a featured project, category filters, cards showing status (🔨 Building, ✅ Done, 💡 Idea, ⏸ Paused) and the month, and the Buy BL a Beer card.

Edit `site/config/projects.json`. Each project has `title`, `category`, `status`, `date` (`2026-12`), `excerpt`, `icon` (an emoji), `color`, `tags`, and optional `url` and `featured: true`. For a photo instead of an emoji, put it in `site/config/projects/` and set `"image": "coop.jpg"`; 16:9 works best. No restart is needed.

## 4. Super Bowl squares

**Why it's built in rather than taken from GitHub:** most squares projects on GitHub are one-off weekend projects. Many are abandoned. Many need a separate database or Firebase account, or have no admin controls. This one runs in the same container as everything else, keeps its data in a single file, and covers the whole game day:

1. **Admin** (password = `ADMIN_PASSWORD`) creates a board: teams, price per square, payout for each quarter, optional max squares per person, and notes such as how to pay.
2. **Share the link.** People tap an empty square and type their name. Their own squares are highlighted, and the board refreshes every 15 seconds.
3. **Lock the board.** The numbers 0–9 for each team are drawn at random *at lock time*, so nobody can pick knowing the numbers.
4. **Enter the score** after each quarter. The winning square lights up, and the winner and payout appear under the board.

Admins can also fill in or clear squares for people who paid in person, unlock, redraw numbers, or delete a board.

**Paying:** when a board has a price, anyone with squares sees a **Pay $X with Venmo** bar: price × their unpaid squares, with a note naming the board and the person. When the money arrives in Venmo, an admin taps the square (or uses **Payments → Mark all paid** for that person) and it gets a green ✓. The Payments list shows who still owes what.
