# SiteTrac

Local-first work travel itinerary, automatic cancellation/change reconciliation, and job expense tracker for **Linux desktop** and **Android**. Capture offline anywhere; auto-OCR receipts and folios when online.

## What's Included (and What's Intentionally Left Out)
- **Site-First Travel Tracking:** Organize flights, hotels, and rental cars by **Site Name**, Job Code, and persistent **Site Notes**.
- **Automatic Change & Cancellation Re-Checking:** Syncs with **Gmail** (provider-abstracted for future **Work Outlook**), actively re-searches for all open confirmation codes (PNRs), immediately archives cancelled legs, updates Google Calendar, and raises **Expense Review Flags** so refunds, travel credits, and change fees never break job totals.
- **Multi-Modal Expense Tracker → Excel Export:** Capture expenses via **text**, **receipt photo** (saved offline + auto-OCR when online), or **voice**, resolve booking adjustments in 1 click, and export a formatted multi-sheet **`.xlsx` Job Expense Report** with dynamic Excel `SUM`/`SUMIF` formulas.
- **Offline Documents & Project Manuscript Excel Viewer:** Attach PDFs, boarding passes, receipt photos, and `.xlsx` project manuscript spreadsheets offline with built-in sheet preview and version replacement.
- **Local-First Storage + Optional Cloud Sync:** IndexedDB via Dexie stores everything locally; optional SiteTrac Cloud sync keeps devices in step when you want it.
- **Zero-OAuth Inbound Email Forwarding:** Forward confirmations to your `@flyingqmail.com` address and SiteTrac picks them up without OAuth or API keys.
- **BYOK / Self-Hosted Setup (Optional):** Bring your own Gemini API key, or run the Supabase backend yourself for full control over sync and AI proxying.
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

### Option A - Instant Installable PWA (Fastest)
Serve `dist/` over HTTPS (or your local network/Tailscale) and open in Chrome/Brave on Android → **Menu → Add to Home screen / Install app**. Offline Service Worker, camera receipt capture, voice recording, Google Drive sync, and Web Share API all work out of the box.

### Option B - Native Android APK via Capacitor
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

Because SiteTrac runs locally with no mandatory third-party server, you connect it directly to your own Google Cloud OAuth Client ID (free):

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

### Optional SiteTrac Cloud Sync & Email Forwarding
- **Cloud sync:** Point SiteTrac at your own Supabase project (BYOK/self-hosted) or the hosted backend to sync across devices. Everything still works with zero network connectivity; sync is additive, never blocking.
- **Inbound email forwarding:** Forward confirmations and receipts to your `@flyingqmail.com` address for zero-OAuth ingestion - no Gmail OAuth scopes required.

---

## Running Tests

```bash
npm test
npm run typecheck
npm run build
```