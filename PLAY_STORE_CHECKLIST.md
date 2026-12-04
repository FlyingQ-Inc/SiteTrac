# SiteTrac — Google Play Console Launch Checklist

Everything needed to publish SiteTrac (`com.flyingq.sitetrac.app`) once your Google Play Console developer account verification completes.

> **IMPORTANT:** Confirm your permanent Android Package ID (`applicationId`) in `capacitor.config.ts` and `android/app/build.gradle` **before** your first upload (`com.flyingq.sitetrac.app`). Google Play never allows changing an app's package ID after first upload.

---

## 1. Required URLs (Auto-hosted on GitHub Pages)

- **Privacy Policy URL:** `https://flyingq-inc.github.io/SiteTrac/privacy.html`
- **Account Deletion URL:** `https://flyingq-inc.github.io/SiteTrac/delete-account.html`
- **Terms of Service URL:** `https://flyingq-inc.github.io/SiteTrac/terms.html`
- **App Website:** `https://flyingq-inc.github.io/SiteTrac/`

---

## 2. Store Graphics (Ready in `store-assets/`)

- **App Icon (512×512 PNG):** `store-assets/play-store-icon-512.png`
- **Feature Graphic (1024×500 PNG):** `store-assets/play-store-feature-1024x500.png`
- **Phone Screenshots (capture 2–4 from phone):**
  1. Projects Home (with Unclassified Receipts quick-assign card)
  2. Project Detail — Costs tab + Combined PDF Expense Packet button
  3. Global Floating Voice Assistant sheet
  4. Settings & SiteTrac Cloud sync + AI Quota bar

---

## 3. Store Listing Copy (Copy & Paste)

- **App Name:** `SiteTrac — Projects & Costs`
- **Short Description (≤80 chars):**
  `Offline-first field project costing, receipt OCR, voice logging & PDF packets.`
- **Category:** Business (or Productivity)
- **Data Safety Answers:**
  - Collects data? **Yes** (Email address for optional SiteTrac Cloud login; user-uploaded receipts/photos/documents & transient voice audio for AI extraction).
  - Shared with third parties? **No** (no ads, no analytics brokers).
  - Encrypted in transit? **Yes** (HTTPS/TLS).
  - Users can request data deletion? **Yes** — instant self-service deletion inside Settings (`Delete Cloud Account`) + web URL above.

---

## 4. Generate Your Upload Keystore (1-Time, Keep Offline!)

Run once on your machine (stores the key **outside** the git repo):

```bash
keytool -genkey -v \
  -keystore ~/sitetrac-upload-keystore.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias sitetrac-upload
```

Back up `~/sitetrac-upload-keystore.jks` and its password in your password manager!

### Build Your Signed `.aab` via GitHub Actions (No Local Android Studio Needed)

1. In GitHub repo **Settings → Secrets and variables → Actions**, add:
   - `ANDROID_KEYSTORE_BASE64`: output of `base64 -w 0 ~/sitetrac-upload-keystore.jks`
   - `ANDROID_KEYSTORE_PASSWORD`: your keystore password
   - `ANDROID_KEY_ALIAS`: `sitetrac-upload`
   - `ANDROID_KEY_PASSWORD`: your key password
2. Open **Actions → Build SiteTrac Android App Bundle (AAB & APK) → Run workflow** (`release`).
3. Download the `sitetrac-android-release-aab` artifact and upload the `.aab` to Google Play Console!

---

## 5. Supabase Redirect URL for Native Android Deep Links

In Supabase Dashboard (**Authentication → URL Configuration → Redirect URLs**), add:
- `com.flyingq.sitetrac.app://auth-callback`

---

## 6. Before Inviting External Testers

- Connect a free-tier **Resend** SMTP key in Supabase (**Project Settings → Auth → SMTP**) so signup/magic-link emails aren't capped at Supabase's 2 emails/hour built-in limit.
- If your Play Console is a **Personal** account, collect **12+ Gmail addresses** for Google's mandatory 14-day closed testing track.
