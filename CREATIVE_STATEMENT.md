# Creative Statement & AI Collaboration Disclosure - SiteTrac

## Creative Statement

**SiteTrac** (`com.flyingq.sitetrac.app`) is an offline-first Progressive Web App and Capacitor Android application built for field engineers and traveling contractors to manage project tracking, job costing, receipt/folio OCR, travel cancellation reconciliation, and closeout PDF/Excel packets - backed by a hardened Supabase cloud sync layer and server-guarded Gemini AI proxy.

Every feature in SiteTrac grew directly out of real field-engineering workflows: logging expenses without cellular signal, reconciling airline/hotel cancellations and eCredits, separating company card vs. reimbursable vs. client-billable markup costs, and reliably extracting receipt data from live phone photos without exposing API keys or allowing prompt-injection misuse.

---

## How AI Was Used (Distinguishing Human Authorship vs. Co-Created Portions)

**SiteTrac** was conceived, specified, tested in real field workflows, and governed by **Caleb Quisenberry**, with AI engineering assistance (**Antigravity**).

### What I Authored, Directed, & Decided (Human Contributions)
- **Domain Problem & Product Design:** Defined the entire field-engineering workflow model (project-first hierarchy over travel, job costing, billable markup defaults, payment sources, combined PDF expense packets, card statement CSV matching, mileage/per-diem, and offline-first reliability).
- **Security & Commercial Guardrails:** Directed the move from client-side BYOK keys to a Tier 2 Supabase cloud backend with Row-Level Security, private receipt storage, server-assembled AI prompts, rate/monthly quotas, anti-jailbreak rules, and self-service account deletion for Google Play compliance.
- **Real-World Testing & Bug Discovery:** Tested SiteTrac live on phone and desktop, surfaced real operational bugs (including the photo receipt OCR JSON truncation failure on live camera uploads), managed Supabase secrets, Google/Microsoft OAuth credentials, and Play Store release readiness.

### What Was Co-Created With AI
- **Application & Backend Implementation:** AI co-developed the React 19 / TypeScript / Dexie offline-first frontend, ExcelJS and `pdf-lib` export generators, Supabase Postgres migrations and RLS policies, Capacitor Android packaging (`com.flyingq.sitetrac.app`, API 36), and Supabase Edge Functions (`ai-proxy`, `delete-account`).
- **Diagnostics & Hardening:** AI diagnosed the `ai-proxy` Gemini thinking-model output token truncation bug (`unterminated string in JSON at position 34`, commit `7235c48`), increased output/thinking-safe token budgets with clean JSON extraction, deployed the Edge Function update, and maintained automated Vitest unit tests and TypeScript checks.
- **Documentation & Verification:** AI generated technical documentation, architecture diagrams, Play Store checklists, and synced project milestone logs to Obsidian and GitHub.