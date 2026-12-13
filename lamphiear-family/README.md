# LamphiearFamily.com

The family's front door. One small app serves three pages, and Caddy puts everything on HTTPS:

| URL | What |
|---|---|
| `https://lamphiearfamily.com` | Homepage with links to everything (edit `site/config/links.json`) |
| `https://lamphiearfamily.com/chickens/` | Live coop dashboard fed by an ESP32 |
| `https://lamphiearfamily.com/squares/` | Super Bowl squares boards |
| `https://photos.lamphiearfamily.com` | Immich |
| `https://media.lamphiearfamily.com` | Jellyfin |
| `wildlandfirecommunity.org` and its subdomains | Redirect to the matching new address |

```
lamphiear-family/
├── docker-compose.yml       # site + Caddy
├── Caddyfile                # domains, subdomains, old-domain redirects
├── .env.example             # copy to .env
├── site/                    # Node app (homepage, chickens, squares)
│   ├── config/links.json    # homepage links: edit this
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

   The `*` record means any new subdomain (`photos.`, `media.`, and later ones) works without another DNS change.
3. **If your home IP changes** (most home internet does): copy however `wildlandfirecommunity.org` is kept updated today. With Namecheap Dynamic DNS, turn it on for the new domain under **Advanced DNS → Dynamic DNS**. Then add the new domain to your updater (ddclient, your router, or the Namecheap DDNS client) for hosts `@` and `*`.
4. **Keep the old domain's DNS records** for now, so old links keep working through the redirects in the `Caddyfile`. Make sure every old subdomain you used is listed there. You can let `wildlandfirecommunity.org` expire once nobody uses it anymore.
5. **Tell each app its new address:**
   - **Immich:** Administration → Settings → Server Settings → **External Domain** = `https://photos.lamphiearfamily.com`. Then update the server URL in the phone app.
   - **Jellyfin:** Dashboard → Networking: update any *Published Server URIs* or known-proxy settings that mention the old domain. Then update the server address in apps and TVs.

> **Already using Nginx Proxy Manager, Traefik, or Cloudflare Tunnel?** Then skip the `caddy` service. Run only `site` (`docker compose up -d site`) and add proxy hosts in the tool you already use: `lamphiearfamily.com → <server>:3000`, `photos.… → Immich`, `media.… → Jellyfin`. Only one program can own ports 80/443.

## 2. Run it

On the server (with Docker installed):

```bash
git clone <this repo> && cd projects/lamphiear-family
cp .env.example .env
nano .env                       # set ACME_EMAIL, ADMIN_PASSWORD, COOP_API_KEY, upstream ports
docker compose up -d --build
```

Forward ports **80 and 443** on your router to this server. Caddy gets the certificates by itself on first start; watch with `docker compose logs -f caddy`.

**Add a link to the homepage:** edit `site/config/links.json` and refresh the page. No restart is needed. For a new app that needs its own subdomain, also add a block to `Caddyfile`, then run `docker compose restart caddy`.

**Back up:** the `site_data` Docker volume holds the squares boards and coop history.

## 3. Chicken coop page

The ESP32 POSTs a small JSON reading every few minutes. The page shows the latest values, a temperature and humidity chart (24 hours, 3 days, or 7 days), and an "offline" badge if the coop goes quiet for 20 minutes or more.

**Starter sketch:** `esp32/coop_sensor/coop_sensor.ino` (DHT22 temp/humidity + reed switch on the door). Set your Wi-Fi, the server's LAN IP, and the same `COOP_API_KEY` as in `.env`, then flash it from the Arduino IDE.

**Send any fields you like.** Known names get friendly labels: `tempF`/`tempC`, `humidity`, `door`, `light`, `waterLevel`, `feedLevel`, `eggsToday`, `heater`, `outsideTempF`, `rssi`. Any other field shows up with its raw name.

```bash
# Test without hardware:
curl -X POST http://<server-ip>:3000/api/coop/reading \
  -H "Content-Type: application/json" -H "X-Coop-Key: <COOP_API_KEY>" \
  -d '{"tempF": 41.5, "humidity": 63, "door": "Closed", "eggsToday": 4}'
```

**Camera:** an ESP32-CAM can POST a JPEG to `/api/coop/snapshot` with the same `X-Coop-Key` header and `Content-Type: image/jpeg`. The page shows the newest one:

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

## 4. Super Bowl squares

**Why it's built in rather than taken from GitHub:** most squares projects on GitHub are one-off weekend projects. Many are abandoned. Many need a separate database or Firebase account, or have no admin controls. This one runs in the same container as everything else, keeps its data in a single file, and covers the whole game day:

1. **Admin** (password = `ADMIN_PASSWORD`) creates a board: teams, price per square, payout for each quarter, optional max squares per person, and notes such as how to pay.
2. **Share the link.** People tap an empty square and type their name. Their own squares are highlighted, and the board refreshes every 15 seconds.
3. **Lock the board.** The numbers 0–9 for each team are drawn at random *at lock time*, so nobody can pick knowing the numbers.
4. **Enter the score** after each quarter. The winning square lights up, and the winner and payout appear under the board.

Admins can also fill in or clear squares for people who paid in person, unlock, redraw numbers, or delete a board.
