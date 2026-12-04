# SiteTrac

Local-first work travel itinerary, automatic cancellation/change reconciliation, and job expense tracker for **Linux desktop** and **Android** — with zero remote backend server.

## What's Included (and What's Intentionally Left Out)
- **Site-First Travel Tracking:** Organize flights, hotels, and rental cars by **Site Name**, Job Code, and persistent **Site Notes**.
- **Automatic Change & Cancellation Re-Checking:** Syncs with **Gmail** (provider-abstracted for future **Work Outlook**), actively re-searches for all open confirmation codes (PNRs), immediately archives cancelled legs, updates Google Calendar, and raises **Expense Review Flags** so refunds, travel credits, and change fees never break job totals.
- **Multi-Modal Expense Tracker → Excel Export:** Capture expenses via **text**, **receipt photo** (saved offline + Gemini Vision OCR), or **voice**, resolve booking adjustments in 1 click, and export a formatted multi-sheet **`.xlsx` Job Expense Report** with dynamic Excel `SUM`/`SUMIF` formulas.
- **Offline Documents & Project Manuscript Excel Viewer:** Attach PDFs, boarding passes, receipt photos, and `.xlsx` project manuscript spreadsheets offline with built-in sheet preview and version replacement.
- **Google Drive Sync (plus Optional Syncthing Folder Sync):** Conflict-safe per-record JSON + content-addressed attachments (`My Drive / SiteTrac`).
- **Zero Bloat:** No maps/navigation, live flight/gate/baggage tracking, loyalty points, fare trackers, or travel guides.

---

## Running on Linux Desktop

```bash
cd /home/gryngo/Projects/SiteTrac
npm install
npm run build
./scripts/sitetrac-desktop.sh
```

To add **SiteTrac** to your desktop app launcher (Omarchy / Hyprland / standard XDG):
```bash
chmod +x /home/gryngo/Projects/SiteTrac/scripts/sitetrac-desktop.sh
cp /home/gryngo/Projects/SiteTrac/scripts/sitetrac.desktop ~/.local/share/applications/
```

For live development:
```bash
npm run dev
# Opens on http://localhost:4747
```

---

## Installing on Android

### Option A — Instant Installable PWA (Fastest)
Serve `dist/` over HTTPS (or your local network/Tailscale) and open in Chrome/Brave on Android → **Menu → Add to Home screen / Install app**. Offline Service Worker, camera receipt capture, voice recording, Google Drive sync, and Web Share API all work out of the box.

### Option B — Native Android APK via Capacitor
`capacitor.config.ts` is preconfigured (`com.flyingq.sitetrac.app`). Once Android SDK + JDK are installed:
```bash
npm install @capacitor/android
npm run build
npx cap add android
npx cap sync android
npx cap open android
```

---

## 2-Minute Google Setup (Gmail + Calendar + Drive)

Because SiteTrac runs 100% locally with no third-party server, you connect it directly to your own Google Cloud OAuth Client ID (free):

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project (e.g., `SiteTrac`).
2. Under **APIs & Services → Library**, enable:
   - **Gmail API**
   - **Google Calendar API**
   - **Google Drive API**
3. Under **OAuth consent screen**, choose **External**, add your Gmail address under **Test users**, and add scopes:
   - `https://www.googleapis.com/auth/gmail.readonly`
   - `https://www.googleapis.com/auth/calendar.events`
   - `https://www.googleapis.com/auth/drive.file`
4. Under **Credentials → Create Credentials → OAuth client ID → Web application**:
   - Add Authorized JavaScript origins: `http://localhost:4747` and `http://127.0.0.1:4747` (plus your Android PWA origin if hosted).
5. Copy the **Client ID** into **SiteTrac → Settings → Google Account** and click **Connect Google**.

### Hybrid AI Parsing (Optional Gemini API Key)
SiteTrac works offline using deterministic Schema.org + regex parsers. For high-accuracy parsing of messy cancellation emails, receipt photos, and voice notes:
1. Get a Gemini API key (starts with `AQ.` or `AIzaSy`) from [Google AI Studio](https://aistudio.google.com/apikey).
2. Paste it into **SiteTrac → Settings → Hybrid AI Parser** and click **Save & Test Key**.

---

## Reconciling a Card Statement CSV

Open a project and import a statement CSV in the Card Statement CSV Matcher. Posted charges can match charges or fees; posted refunds can only match recorded refunds. This applies to both exact amounts and suggested amount corrections. An airline or other supplier travel credit is not a card refund and is excluded from statement matching.

For example, if a hotel charge and its refund are both $100, the refund row stays unmatched until there is a separate refund entry. Review unmatched rows before adding them to project costs. This change does not modify existing expenses.

---

## Running Tests

```bash
npm test
npm run typecheck
npm run build
```
