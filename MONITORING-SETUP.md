# PROTECTHER — Uptime Monitoring (UptimeRobot) Setup

External "is it down?" monitoring for the PROTECTHER Audit Panel. This catches the
failures the server can't self-report — the machine off, internet/tunnel down, or a
total outage. (Backend *crashes* are already auto-handled by the `PROTECTHER-Backend`
Windows service, which restarts it; this covers everything else.)

Free UptimeRobot plan = 5-minute checks, which is fine here.

---

## 1. Account
- Go to **https://uptimerobot.com** → sign up / log in (use a shared/company email you keep access to, e.g. `techviewai@gmail.com`).

## 2. Add the alert contact (who gets emailed)
- Left menu → **My Settings → Alert Contacts → Add Alert Contact**.
- Type: **E-mail**, value: **`prasad.palekar@protecther.in`** → Save.
- **Verify it:** UptimeRobot sends a confirmation email to that address — open it and click verify, or the alerts won't fire.
- (Optional) add a second contact, e.g. `techviewai@gmail.com`, as a backup.

## 3. Create the two monitors
Left menu → **Dashboard → + New monitor** (do this twice).

### Monitor A — the website (frontend)
| Field | Value |
|-------|-------|
| Monitor Type | **HTTP(s)** |
| Friendly Name | `PROTECTHER - Website` |
| URL | `https://audit.protecther.in` |
| Monitoring Interval | 5 minutes |
| Alert Contacts To Notify | ✅ prasad.palekar@protecther.in (+ backup) |

### Monitor B — the backend API (health check) ⭐ most important
| Field | Value |
|-------|-------|
| Monitor Type | **Keyword** |
| Friendly Name | `PROTECTHER - API health` |
| URL | `https://api-audit.protecther.in/health` |
| Keyword Type | **Alert when keyword NOT exists** (i.e. down if the word is missing) |
| Keyword Value | `ok` |
| Monitoring Interval | 5 minutes |
| Alert Contacts To Notify | ✅ prasad.palekar@protecther.in (+ backup) |

> Why Keyword for the API: `/health` returns `{"status":"ok",...}`. A plain HTTP monitor only
> checks for a 2xx response; the keyword check also confirms the backend is actually answering
> correctly (not just returning an error page with a 200).

Having **both** lets you tell them apart:
- Website down **and** API down → whole box / tunnel / internet is down.
- Website up but **API down** → backend problem (rare now, service auto-restarts).

## 4. Housekeeping
- **Delete the old staging "TEST" monitor** if one exists (left over from an earlier trial) so it
  doesn't send noise.
- Do **not** point a monitor at the staging hostnames (`staging-audit...`) — those aren't always
  running and would false-alarm.

## 5. (Optional) Public status page
- Left menu → **Status Pages → Add** → include both monitors → gives a shareable
  `https://stats.uptimerobot.com/...` page for the client/team.

## 6. Test it
- Easiest: in UptimeRobot, **Pause** then **Resume** a monitor, or temporarily stop the backend
  service (`Stop-Service protectherbackend.exe` as admin) — within ~5 min you should get a
  **"Monitor is DOWN"** email; start it again (`Start-Service ...`) and you'll get **"…is UP"**.
  Remember to restart the service if you test that way.

---

**Result:** if the site or API goes down, prasad.palekar@protecther.in gets an email within ~5
minutes (and again when it recovers) — so you hear about outages before users complain.
