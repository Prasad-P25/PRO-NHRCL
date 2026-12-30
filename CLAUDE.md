# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

PROTECTHER Audit Panel - A full-stack web application for managing construction safety audits. PROTECTHER is a safety auditing organization that conducts audits for multiple client projects. This platform tracks audit compliance, KPIs (LTIFR, TRIFR), CAPA management, and safety maturity assessments across project packages.

## Tech Stack

- **Backend**: Node.js 18+, Express, TypeScript, PostgreSQL 15+, JWT auth, Winston logging, nodemailer
- **Frontend**: React 18, TypeScript, Vite, Tailwind CSS, Zustand (state), React Query, Radix UI, Recharts

## Commands

### Development
```bash
npm install               # Install all dependencies (both workspaces)
npm run dev               # Start both frontend (port 3000) and backend (port 5000)
npm run dev:frontend      # Frontend only
npm run dev:backend       # Backend only
```

### Database
```bash
npm run db:migrate        # Run migrations (backend workspace)
npm run db:seed           # Seed sample data (roles, users, categories, sample audits)
npm run cleanup --workspace=backend   # Clean up duplicate records
npm run backup --workspace=backend    # Backup database
```

Migrations are in `backend/src/database/migrations/`. Schema is defined in `migrate.ts`.

### Build & Lint
```bash
npm run build             # Build both workspaces
npm run lint --workspace=frontend    # Lint frontend
npm run lint --workspace=backend     # Lint backend
npm run preview --workspace=frontend # Preview production build
```

### Testing
```bash
# Frontend (Vitest)
npm run test --workspace=frontend           # Run all tests
npm run test:ui --workspace=frontend        # Interactive UI
npm run test:coverage --workspace=frontend  # Coverage report
npx vitest run frontend/src/path/to/file.test.ts  # Single file (from root)

# Backend (Jest)
npm run test --workspace=backend            # Run all tests
npm run test:watch --workspace=backend      # Watch mode
npm run test:coverage --workspace=backend   # Coverage report
npx jest src/__tests__/file.test.ts         # Single file (run from backend/)
```

Frontend tests in `frontend/src/**/*.{test,spec}.{ts,tsx}`, backend tests in `backend/src/__tests__/`.

## Architecture

### Monorepo Structure
- Root `package.json` uses npm workspaces (`frontend/`, `backend/`)
- `concurrently` runs both servers in dev mode

### Database Schema (PostgreSQL)

**Core Tables:**
- `projects` - Client projects (code, name, client_name, location, status)
- `project_sections` - Sections of a project (migrations 019-020): code, name, `contractor_name` (ONE contractor per section), `checklist_types` TEXT[] (default standards required; NULL/empty = all). See "Sections" below.
- `packages` - Sites within projects (project_id FK, optional `section_id` FK, code, name, contractor_name = optional override of the section's, `checklist_types` = optional override of the section's standards). Codes are unique PER SECTION (partial unique indexes), or per project when unsectioned.
- `user_section_assignments` - user ↔ whole section (migration 020); folded into `req.user.packageIds` live, so future packages are covered.
- `package_audit_frequencies` - (package, checklist_type) → Quarterly / Half-yearly / Yearly (migration 021). `projects.fy_start_month` (1–12, default 4 = Apr) sets where the year starts.
- `users` - Auth & profile (email, password_hash, role_id FK, package_id FK = primary/legacy package, reset_token)
- `roles` - 6 roles with JSONB permissions
- `user_project_assignments` - Many-to-many user↔project with is_default flag
- `user_package_assignments` - Many-to-many user↔package (migration 011). Authoritative package-scope set for an auditor/client: 0 rows = full access to all packages in project, 1+ = locked to exactly those. See "Auditor Package Scoping" below.

**Audit System:**
- `checklist_types` - Registry of audit STANDARDS (migration 015): `code` (EHS / ISO9001 / …), `name`, `family` ('EHS' | 'ISO' — drives status buttons + report style). Adding a standard later = insert a row + seed its checklist (no code change). See "Multi-Standard Audits" below.
- `audit_categories` - 28 EHS categories (MAHSR V5 checklist: Statutory, SHE, HIRA, Permits, Scaffolding … Rigging, Casting, PT Strand, RMC, Reinforcement, Shuttering) loaded from the MAHSR workbook via `reload-checklist.ts` (NOT seeded), PLUS the ISO 9001 checklist (8 clause categories, seeded by `seed-quality-checklist.ts`). **`type` = the standard discriminator** (migration 015: EHS rows='EHS', ISO rows='ISO9001'); UNIQUE is now `(code, type)` so each standard uses its own clause codes.
- `audit_sections` - Sub-sections within categories (category_id FK)
- `audit_items` - ~871 checkpoint items (section_id FK, audit_point, priority P1/P2/P3). Per-audit ad-hoc points added by auditors are stored here with `is_custom=true` + `created_in_audit_id` (scoped to one audit; partial unique indexes let two audits reuse the same sr_no in a section).
  - **`effective_from` (migration 010) — "new checkpoints → new audits only".** An audit's checklist includes a master item only when `effective_from <= the audit's created_at::date`. Existing items were baselined to `2000-01-01` (appear everywhere); new items (added via Checklist Management) default to `CURRENT_DATE`, so they appear in NEW audits only and don't disrupt in-progress/older ones. Enforced in `getAllCategories` (`?forAuditId=` scopes the checklist) AND the `submitAudit` "all items marked" guard. GOTCHA: re-running `reload-checklist.ts` would reset effective_from to today for all items — baseline them again if you do.
- `audits` - Main audit record (package_id, auditor_id, status, compliance_percentage, locked_at)
- `audit_category_selection` - Many-to-many audit↔categories
- `package_categories` - Per-package preset checklist (migration 012). Many-to-many package↔categories. Empty for a package = no preset (auditor sees all categories, old behavior). Rows present = that package's curated checklist. See "Per-Package Preset Checklist" below.
- `audit_responses` - Item responses: status C/NC/NA/NV/**RM**, observation, risk_rating, capa_required. `RM` (Removed) excludes an item from that audit's reports and compliance (reversible).
  - **risk_rating is now picked directly as `P1`/`P2`** (audit screen dropdown: "P1 (High priority)" / "P2 (Low priority)"; NC defaults to `P2`). It used to be Critical/Major/Minor/Observation, collapsed to P1/P2 only in the report — confusing (Major→P2). Now what you pick is what prints. The report maps directly and stays backward-compatible with legacy values: `['P1','Critical','High'] → P1`, everything else → P2 (`exportNCReport` + `exportToWord`). Note: `audit_items.priority` (P1/P2/P3) is a SEPARATE field (the checkpoint's built-in priority) and is NO LONGER shown as a row badge — it caused P1/P2 to appear on Compliant rows and clash with the risk P1/P2. The audit execution row badge now shows the **NC risk P1/P2 and ONLY on NC rows** (Compliant/NA/NV show no badge). A shared `riskLevel(rr)` helper (`['P1','Critical','High'] → P1`, else P2) drives BOTH the row badge and the **sticky progress-bar counters** — `Progress N/total`, **NC: n**, **P1: n**, **P2: n** (computed client-side from current responses) — so badge, counter, and report always agree.
- `audit_response_history` - Change tracking with old/new values, changed_by, ip_address
- `audit_evidences` - File uploads linked to responses
- `audit_comments` - Discussion threads on audits
- `audit_attachments` - Audit-level file attachments
- `audit_removed_sections` - Sub-sections an auditor removed from an audit (migration 014). One row per removed (audit, section); `prior_statuses` JSONB snapshots each item's status at removal so Restore returns them exactly (Option A). See "Remove Sub-section" below.

**CAPA:**
- `capa` - Corrective/Preventive Actions (response_id FK, finding_description, root_cause, corrective_action, preventive_action, responsible_person, target_date, status, verified_by)
  - **Client rectification flow** (migration 008): `rectification_status` (To Fix → Submitted → Approved/Rejected), `rectification_submitted_at`, `rectification_reviewed_by`, `rectification_reviewed_at`, `rectification_review_note`. Tracked separately from `status` so existing CAPA analytics/close logic is untouched. Approving a rectification also closes the CAPA.
- `capa_evidences` - "fixed / after" photos for a CAPA (capa_id FK), kept separate from the auditor's original `audit_evidences` "problem / before" photos. `kind` distinguishes `client_fix` (Phase 1 client upload) from `followup_verify` (Phase 2 auditor on-site photo, linked via `capa_followup_id`).
- **Follow-up Audits (Phase 2, migration 009):**
  - `followup_rounds` - one row per follow-up round per package (`round_no` 1..2, enforced; `status` In Progress/Completed, `conducted_date`, `conducted_by`, `notes`). Max 2 rounds per package.
  - `capa_followups` - the auditor's per-NC outcome within a round (`outcome` = Closed/Partial/Still Open, `observation`, `verified_by`, `verified_at`; unique per (round, capa)). Closing (`Closed`) sets `capa.status='Closed'` when the round is completed. This history feeds the Phase 3 close-out report.

**KPI:**
- `kpi_indicators` - 14 indicator definitions (7 Leading, 7 Lagging) with formulas and benchmarks
- `kpi_entries` - Monthly data (package_id, indicator_id, period_month/year, target_value, actual_value, man_hours_worked, incidents_count)

**Maturity:**
- `maturity_assessments` - Assessment records (package_id, overall_score, status)
- `maturity_responses` - Question scores 1-5 with evidence, gaps, recommendations (10 dimensions, ~50 questions)

**Support:**
- `notifications` - In-app notifications with type, priority, is_read
- `audit_logs` - System audit trail with JSONB old/new values (DORMANT — nothing writes to it)
- `error_logs` - Built-in error recorder (migration 013): backend 500s + frontend crashes. See "Error Log" below.
- `scheduled_reports` / `generated_reports` - Report scheduling and history

### Backend (`backend/src/`)

```
├── index.ts                 # Express app setup, middleware, route mounting
├── controllers/             # Business logic (13 controllers)
│   ├── auth.controller.ts       # Login, logout, password reset
│   ├── audit.controller.ts      # Audit CRUD, responses, exports (largest ~71KB)
│   ├── capa.controller.ts       # CAPA CRUD, analytics, email notifications
│   ├── kpi.controller.ts        # KPI entries, trends, summary calculations
│   ├── dashboard.controller.ts  # Aggregated metrics
│   ├── maturity.controller.ts   # Assessment with hardcoded 10-dimension model
│   └── ...
├── routes/                  # Express route definitions (/api/v1/*)
├── middleware/
│   ├── auth.ts              # JWT verify, authorize(...roles), project access check
│   ├── rateLimiter.ts       # 100/min general, 5/min auth, 10/min uploads
│   ├── errorHandler.ts      # AppError class, global error handler
│   └── requestLogger.ts     # Winston request logging
├── services/
│   └── email.service.ts     # Nodemailer SMTP, CAPA notification templates
├── jobs/
│   └── capaReminder.ts      # Daily job: overdue/due-soon CAPA notifications
├── utils/
│   ├── logger.ts            # Winston config (console + file, 5MB rotation)
│   └── tokenBlacklist.ts    # In-memory revoked tokens (hourly cleanup)
└── database/
    ├── connection.ts        # PostgreSQL pool
    ├── migrate.ts           # Schema migrations
    ├── seed.ts              # Sample data
    └── migrations/          # Individual migration files
```

### Frontend (`frontend/src/`)

```
├── App.tsx                  # React Router setup, all routes
├── main.tsx                 # Entry point, QueryClientProvider
├── services/
│   ├── api.ts               # Axios instance with interceptors (JWT, X-Project-Id, 401 handler)
│   ├── audit.service.ts     # Audit CRUD, responses, evidence, Word export
│   ├── capa.service.ts      # CAPA CRUD, close
│   ├── kpi.service.ts       # KPI entries, summary
│   ├── maturity.service.ts  # Assessment CRUD
│   ├── dashboard.service.ts # Overview, KPI summary
│   ├── settings.service.ts  # Users, roles, packages, checklist CRUD
│   └── ...
├── store/
│   ├── authStore.ts         # Zustand: user, token, isAuthenticated (persisted)
│   └── appStore.ts          # Zustand: sidebarOpen, currentProject, packages, categories
├── pages/                   # 21 page components
│   ├── Dashboard.tsx        # KPI gauges, compliance charts, CAPA status, trends
│   ├── AuditList.tsx        # Filterable audit list with export
│   ├── NewAudit.tsx         # Multi-step wizard (package→type→categories→schedule)
│   ├── AuditExecution.tsx   # Main audit page: category→section→item tree, responses, evidence
│   ├── CAPAList.tsx         # CAPA management with status filters
│   ├── CAPAAnalytics.tsx    # Charts: status breakdown, trends, overdue analysis
│   ├── KPIDashboard.tsx     # Line charts, benchmarks, alerts
│   ├── KPIEntry.tsx         # Bulk monthly data entry
│   ├── MaturityAssessment.tsx # Radar chart, dimension scoring
│   └── ...
├── components/
│   ├── layout/              # MainLayout (Header+Sidebar), ProjectSelector, ProjectGuard
│   ├── audit/               # AuditComments, AuditAttachments
│   └── ui/                  # Radix-based primitives (button, dialog, table, etc.)
├── lib/
│   ├── utils.ts             # cn() helper for Tailwind classes
│   └── export.ts            # Excel (xlsx) and PDF (jspdf) export utilities
└── hooks/                   # useDebounce, useLocalStorage, etc.
```

### API Endpoints

All routes under `/api/v1/`. Health check at `/health`.

| Module | Key Endpoints |
|--------|---------------|
| **auth** | POST login, logout, refresh, forgot-password, reset-password |
| **users** | GET/PUT /me, CRUD /users, pagination & filtering |
| **projects** | CRUD, GET /:id/users, POST /:id/users, POST /:id/set-default |
| **packages** | CRUD, GET /:id/audits, GET /:id/kpis (create/update = Super Admin only; the by-id GETs are project-scoped — see IDOR note below) |
| **audits** | CRUD, POST /:id/submit, /:id/approve, /:id/reject |
| | GET/POST /:id/responses, GET /:id/history |
| | GET/POST /:id/comments, GET/POST /:id/attachments |
| | GET /:id/export-word (?only=nc|c = Only NC / Only C; default mix), /:id/export-nc-report, /:id/export-nc-excel |
| | POST /responses/:id/evidence |
| **audit-categories** | CRUD categories, sections, items |
| **capa** | CRUD, GET /analytics, POST /:id/close; client rectification (/my-corrections, /:id/rectification-evidence, /:id/submit-rectification, /review-queue, /:id/review) |
| **followups** | GET /packages/:id/followup-audits (the package's audits/periods with NCs), GET/POST /audits/:id/followups (list/start round — PER AUDIT since migration 021), GET /followups/:roundId, POST /:roundId/corrections/:capaId (outcome), POST /:roundId/corrections/:capaId/photo, POST /:roundId/complete; GET /audits/:id/close-out-report (Phase 3 .docx) |
| **sections** | GET /sections (current project), POST / PUT /:id / DELETE /:id (Super Admin + PMC Head; delete refused while it has packages) |
| **kpi** | GET /indicators, /summary, /trends, CRUD /entries |
| **dashboard** | GET /overview, /project-comparison, /package/:id, /kpi-summary |
| **maturity** | GET /model, CRUD assessments, PUT /:id/responses, POST /:id/submit |
| **roles** | CRUD with permission matrix |
| **notifications** | GET list, PUT /:id/read, PUT /mark-all-read, DELETE |
| **reports** | GET compliance-summary, nc-summary, capa-status, trend-analysis, POST /export |
| **scheduled-reports** | CRUD, POST /:id/toggle, /:id/run, /generate |

### API Response Format
```json
{ "success": boolean, "data": T, "message"?: string }
// Paginated:
{ "success": true, "data": [], "total": n, "page": n, "pageSize": n, "totalPages": n }
```

### Frontend Routes

Protected routes wrapped in `MainLayout`. Key paths:
- `/` - Dashboard
- `/audits`, `/audits/new`, `/audits/:id` - Audit management
- `/capa`, `/capa/analytics`, `/capa/open`, `/capa/overdue` - CAPA tracking
- `/kpi`, `/kpi/dashboard`, `/kpi/entry` - KPI data
- **Hidden (unused) features** — all fully built but 0-data/unused for this deployment, so
  removed from nav/routes/tabs as of 2026-07. Code + DB tables retained; reversible via the
  relevant "Hide ..." commit. Re-enable by restoring the nav item + route (+ tab):
  - **KPI** (`/kpi*`) — sidebar group, routes, Dashboard KPI gauges, and the KPI report tab.
    Tables `kpi_indicators`/`kpi_entries` kept.
  - **Maturity Assessment** (`/maturity*`) — sidebar section + routes. Tables
    `maturity_assessments`/`maturity_responses` kept (MaturityList/MaturityAssessment pages).
  - **Project Comparison Dashboard** (`/projects/dashboard`) — only useful with multiple
    projects. `ProjectDashboard` page kept.
  - **Scheduled/auto reports** — the "Scheduled" tab in `Reports.tsx` (scheduler + history);
    manual report export retained. `scheduled_reports`/`generated_reports` tables + backend kept.
  - **Unused roles** — only Super Admin, Auditor, Client are shown in the user-creation/filter
    dropdowns (`UserManagement.tsx` `VISIBLE_ROLE_NAMES`); PMC Head/Package Manager/Contractor/
    Viewer still exist in the DB.
- `/projects`, `/projects/:id/settings` - Multi-project management
- `/settings/users`, `/settings/roles`, `/settings/checklist` - Admin settings
- `/profile` - User profile

## Business Logic

### Audit Workflow
```
Draft → In Progress → Pending Review → Approved (locked)
                                    → Rejected (return to auditor)
```
- On submit (all enforced server-side in `submitAudit`, so a stale frontend can't bypass):
  1. **Every checklist item must be marked** (any of C/NC/NV/NA, or Removed) — blocks an
     accidental one-tap submit of a half-done audit. Unmarked (null-status) items are rejected
     with a count. Expected set = master items in selected categories + the audit's custom items.
  2. Each **NC needs a photo OR a written observation** (not photo-only).
  3. Auto-creates a CAPA (client fix-task) for **every** NC (no longer gated on capa_required).
- Submit dialog (frontend, `AuditExecution.tsx`) surfaces two things so auditors don't hunt item
  by item: (a) a red block if any item is still unmarked (with "Yes, submit" disabled until all
  are marked — this is the hard gate), and (b) an amber, non-blocking list of **NC items with no
  written observation** (section + item no. + checkpoint), since a photo-only NC is still valid
  to submit — it's a heads-up to fill blanks, not a block.
- On approve: sets `locked_at` timestamp, no further edits allowed
- Audit number format: `AUD-{PACKAGE_CODE}-{YEAR}-{SEQ}`, or `AUD-{SECTION}-{PACKAGE}-{YEAR}-{SEQ}` for a package inside a section (codes repeat across sections). Existing numbers never change.
- Response save (`saveAuditResponses`, `POST /audits/:id/responses`) writes the whole batch in ONE
  transaction and **skips responses whose `auditItemId` isn't a valid item for this audit** (master
  item, or this audit's own custom point) — returns `savedCount` + `skippedCount`. Without the skip,
  a single stale row (e.g. a response for a custom checkpoint the auditor just deleted, still in the
  client's local state) hit a FK violation that rolled back the ENTIRE batch and 500'd every
  auto-save until refresh. Frontend also drops a deleted custom item's local response so the phantom
  isn't sent at all.

### NC / Audit Findings report (`exportNCReport`, `GET /audits/:id/export-nc-report`)
Titled **"Annexure - Audit Findings"**, **A3 landscape** (297×420mm portrait dims + LANDSCAPE;
A3 is the largest practical print size). Downloads as `Audit-Findings-<audit#>-<month>.docx`.
Columns (Recommendation moved to 3rd at management's request, 2026-12-30; Word AND Excel): **S.No ·
Reference Clause No. · Recommendation · Observations · Evidence Photos · Risk Level · Evidence Photos & Remarks · Follow up 1 (Date|Open/close)
· Follow up 2 (Date|Open/close) · Remark**. Field mapping:
- **Reference Clause No.** = `category_name` (bold) + `Reference: <standard_reference>`.
- **Observations** = `observation` (the finding; "—" when blank).
- **Recommendation** = `audit_point` (the checkpoint / what should be).
- **Evidence Photos** = ALL of that NC's photos in the one cell.
- **Evidence Photos & Remarks** = `remarks` only; Follow-up + Remark columns left blank for hand-fill.

**Excel export (the "Excel" button on the audit page).** Server-side `exportNCExcel`
(`GET /audits/:id/export-nc-excel`, uses **ExcelJS** + `sharp`) — mirrors the Word Audit-Findings
columns with **embedded evidence photos** stacked in the Evidence Photos cell (row heights sized
to fit). CAVEAT: images float over rows, so sorting/filtering misaligns them — it's a visual
record, not for analysis. ExcelJS is hoisted to the ROOT `node_modules` (npm workspaces) but
resolves fine from `backend/`. (A client-side data-only Excel via SheetJS existed briefly but was
removed — this photo Excel is the single Excel export.)

### Compliance Calculation
```
Compliance % = Compliant / (Compliant + Non-Compliant) × 100
```
NA, NV, and RM (Removed) items are excluded from the denominator. RM items are also hidden from Word/PDF exports.

### CAPA Workflow
```
Open → In Progress → Closed (with verification)
```
- Auto-created from NC audit responses with `capa_required=true`
- CAPA number format: `CAPA-{YEAR}-{SEQ}`
- Fields: finding_description, root_cause, corrective_action, preventive_action, responsible_person, target_date

### Rectification & Follow-up (client NC-closure workflow)
The full loop from an NC to a clean close-out is split into phases:
- **Phase 1 — Client Portal (shipped):** the CLIENT (Client role, scoped to one package) uploads
  "fixed" photos and submits; an auditor Approves (closes the CAPA) or Rejects. Remote/self-service.
  Pages: `/my-corrections` (client), `/rectifications` (auditor review). See `capa.controller.ts`.
- **Phase 2 — Follow-up Audits (shipped, `followup.controller.ts`):** the AUDITOR verifies the
  still-open NCs ON SITE, in up to **2 rounds**. Per NC: Closed / Partial / Still Open + note + photo.
  Completing a round closes the `Closed` ones (`capa.status='Closed'`); Partial/Still Open carry to
  the next round. A follow-up re-checks ONLY open NCs (not the whole checklist). Pages: `/followups`
  (overview, pick package, start/continue round) and `/followups/round/:roundId` (mark outcomes).
  Nav: Corrections → Follow-up Audits. Staff roles only; project-scoped.
- **Phase 3 — Close-out report (shipped, `followup.controller.ts` `exportCloseOutReport`):** a formal
  per-package Word `.docx` (`GET /packages/:id/close-out-report`, reuses the NC report's docx + sharp
  helpers). Structure: **cover page** (logo, "NON-CONFORMITY CLOSE-OUT REPORT", project · package,
  report no. `COR-<pkg>-<date>`, prepared-by, completion statement) → **Summary** (totals, closure %,
  rounds) → **per-NC evidence table** (Before = `audit_evidences` · Client's Fix = `capa_evidences`
  kind=client_fix · Verified = kind=followup_verify · closure + round outcomes) → **Sign-Off page**
  (Auditor + Client signature lines). Can be generated anytime; still-open NCs are flagged. Button on
  the `/followups` overview. Read-only — no schema change.
Key difference: Phase 1 is the client *claiming* a fix remotely; Phase 2 is the auditor *verifying*
it on site. A CAPA closed in Phase 1 won't appear in a follow-up round (already Closed).

### CAPA Reminder Job (`jobs/capaReminder.ts`)
- Runs every 24 hours (starts on server boot)
- Checks for overdue CAPAs (target_date < today, status != Closed)
- Checks for due-soon CAPAs (due within 3 days)
- Sends in-app notifications + emails to Package Managers

### KPI Formulas
- **LTIFR** = (Lost Time Injuries × 1,000,000) / Man-hours
- **TRIFR** = (Total Recordable Injuries × 1,000,000) / Man-hours
- Leading indicators: Safety Inspections, Hazard Reports, Near Miss, TBT Attendance, PTW Compliance, CAPA Closure Rate
- Lagging indicators: LTIFR, TRIFR, Fatality Rate, Severity Rate, Man-hours, Days Without LTI

### Maturity Assessment
- 10 dimensions: Leadership, Policy, Organization, Risk Management, Competence, Communication, Operational Control, Emergency, Incident Management, Performance
- 5-level scoring: 1=Initial, 2=Developing, 3=Defined, 4=Managed, 5=Optimized
- ~50 questions total, radar chart visualization

## Authentication & Authorization

### JWT Auth
- Token in `Authorization: Bearer <token>` header
- 24h expiry (configurable via JWT_EXPIRES_IN)
- Logout adds token to in-memory blacklist (hourly cleanup)
- Password reset via email token (1-hour expiry)
- Frontend proactively refreshes a still-valid token when <60 min remain (`api.ts`
  `maybeRefreshToken`, single-flight); an already-expired token is NOT refreshed
  (falls through to the 401 handler → clean logout).
- **`/auth/refresh` must return 401, never 500, for a bad token.** `jwt.verify` throws
  `TokenExpiredError`/`JsonWebTokenError`; these are auth failures. Two guards:
  (1) `auth.controller.refreshToken` catch translates them to `AppError(401)`;
  (2) `middleware/errorHandler` maps any `err.name` of `TokenExpiredError`/
  `JsonWebTokenError`/`NotBeforeError` → 401 (belt-and-suspenders for every handler).
  History: previously the raw jwt error hit the global handler as a 500 "Internal
  server error" — the recurring `/auth/refresh` 500 that logged users out, typically
  triggered by client/server **clock skew** at the token-expiry boundary (phone thinks
  the token is still valid so it calls refresh; server sees it as already expired).

### Role Hierarchy (7 roles)
1. **Super Admin** - Full system access, sees all projects
2. **PMC Head** - Project oversight, can approve audits
3. **Package Manager** - Package-level access, CAPA management
4. **Auditor** - Conduct audits
5. **Contractor** - Limited data access
6. **Viewer** - Read-only
7. **Client** - External client scoped to ONE package (`users.package_id`). Sees a stripped-down UI with ONLY their package's Non-Compliance items (the Client Rectification Portal at `/my-corrections`); uploads "fixed" photos and submits for auditor approval. Redirected from `/` to `/my-corrections` (no dashboard). Auditors/PMC/PM review submissions at `/rectifications` (Client Corrections). Client endpoints are package-scoped server-side (IDOR-safe); the review endpoints are project-scoped. See migration 008 + `capa.controller.ts` (getMyCorrections / uploadRectificationEvidence / submitRectification / getReviewQueue / reviewRectification).

### Auditor Package Scoping (single, multiple, or all) — migration 011
An auditor/client can be scoped to a SUBSET of packages, not just one-or-all:
- **Source of truth:** `user_package_assignments` (user ↔ packages, many-to-many). `users.package_id`
  is kept as the "primary" package (display + single-package Client endpoints); `middleware/auth.ts`
  **unions** the two into `req.user.packageIds: number[]`.
- **Access rule** (empty set = no restriction):
  - `packageIds` empty (no rows, NULL `package_id`) → **full access** to all packages in the user's project (the "Mahesh" full/multi-package auditor).
  - 1 id → locked to that one package (old behavior).
  - 2+ ids → locked to **exactly those** packages.
- Enforced server-side wherever scoping applies: `package.controller.getAllPackages` + `assertPackageAccess`
  (`= ANY($n)` / `includes`), `audit.controller` `assertAuditAccess`/`assertResponseAccess` + the
  `getAllAudits` list/count (`a.package_id = ANY(...) OR a.auditor_id = ...`), and `capa.controller`
  (list / stats / corrections filters). Super Admin & PMC Head are always exempt.
- **UI:** User Management (`UserManagement.tsx`) → the old single Package dropdown is now a **checkbox
  list**. `createUser`/`updateUser` accept `packageIds: number[]` (legacy single `packageId` still
  honored via `resolvePackageIds`); `syncPackageAssignments` replaces the set, keeps project access +
  the primary `package_id` column in sync. `getAllUsers`/`getUserById` return `packages` + `packageIds`.
- **Gotcha fixed:** a plain activate/deactivate `updateUser` must NOT send package fields — `updateUser`
  only re-syncs packages when `packageIds`/`packageId` is present, so toggling active no longer wipes
  assignments.

### Per-Package Preset Checklist (migration 012)
Curate, per package, WHICH audit categories apply — so an auditor's job is just to follow the
preset, not choose the scope each time (packages are discipline-specific: Elevators, HVAC, Façade…).
- **Table:** `package_categories` (package↔category). Empty = no preset → package behaves as before
  (all categories). Rows present = the package's checklist.
- **Backend:** `GET /packages/:id/categories` (any user with package access) → `{ categoryIds }`;
  `PUT /packages/:id/categories` (Super Admin) → replace the set (empty array clears it). In
  `package.controller` (`getPackageCategories`/`setPackageCategories`).
- **Admin UI:** Project Settings → Packages tab → the **checklist (☑) icon** per package row opens a
  category-checkbox dialog (`ProjectSettings.tsx`).
- **Auditor UI (`NewAudit.tsx`):** selecting a package loads its preset (`getPackageCategories`). The
  preset is the **universe** for that package across ALL audit types — Full = all preset categories,
  Partial = pick 2+ of them, Focused = pick 1 of them (the category list is filtered to
  `fullCategories`, so an auditor can't wander outside the package's checklist). Smart-default +
  editable; packages with no preset keep the all-28 behavior.

### One open audit per package (duplicate guard)
`createAudit` (`audit.controller.ts`) blocks a new audit when the package already has an OPEN audit
(`status IN ('Draft','In Progress')`) — prevents auditors starting duplicate audits for the same
package (split findings / duplicate NCs). Returns **409** with `{ message, existingAudit: {id,
auditNumber, status, auditorName} }`. **Super Admin is exempt** (can create a parallel audit for
genuine exceptions). Follow-up audits (Phase 2) use a separate mechanism and are unaffected.
Frontend (`NewAudit.tsx`): on package select it fetches `/packages/:id/audits`, and if an open one
exists shows a warning banner + **Resume** button; the proceed button is disabled for non-admins;
the 409 is handled as a backstop (redirects to the existing audit). NOTE: the guard only stops NEW
duplicates — pre-existing duplicate open audits in the data must be resolved manually.

### Multi-Standard Audits (EHS + ISO 9001 …) — migration 015 [Phase 1 shipped]
The app can audit against multiple checklist STANDARDS, chosen per audit. EHS (the 28-category MAHSR
site checklist) and **ISO 9001:2015 (Quality)** ship now; ISO 45001/14001 are cheap follow-ons.
- **Registry:** `checklist_types` (code/name/`family`). `audit_categories.type` = the standard;
  `audits.checklist_type` = which standard an audit used (default 'EHS'). Adding a standard later =
  seed its categories with a new `type` + insert a `checklist_types` row — NO app-code change.
- **Marking by family:** ISO audits add **`OFI`** (Opportunity for Improvement) to the status set —
  `audit_responses.status` CHECK now allows `C/NC/NA/NV/RM/OFI`. OFI is NOT a failure: excluded from
  the conformance % (still `C/(C+NC)`), shown separately. EHS keeps C/NC/NA/NV. NC severity = Major/
  Minor via the existing P1/P2 risk field. Auto-CAPA fires on NC only (OFI never) — already NC-only.
- **Scoping:** `getAllCategories?type=` (or derived from `forAuditId`'s audit) filters by standard;
  `createAudit` stores `checklist_type` and the open-audit guard is now per `(package, checklist_type)`
  — a package can have one open EHS AND one open ISO audit at once. `getAllAudits?type=` filters.
- **Frontend:** `NewAudit.tsx` has a "Checklist Standard" picker (from `/audit-categories/types`);
  `AuditExecution.tsx` shows a blue **OFI** button + ISO wording (Conforming/Nonconformity/Conformance)
  for ISO audits (`isISO = checklistType !== 'EHS'`); standard badge on the audit header + `AuditList`.
  **Checklist Management** (`/settings/checklist`) is standard-scoped (fixed 2026-09-18): a Standard
  dropdown filters categories via `getCategories(type)`, and the Add/Edit Category dialog's old
  hardcoded "Type" field is now a Standard picker (defaults to the selected standard) so new categories
  get the correct `type`. Previously it listed ALL standards' categories mixed + created orphan
  categories tagged 'Compliance'.
- **Seed:** `backend/src/database/seed-quality-checklist.ts` (ISO 9001: 8 categories, 30 sections, 166
  items, `type='ISO9001'`). Non-destructive (only ISO9001 rows); runs as the app DML role via ts-node
  (`DB_NAME=<db> npx ts-node …`), no postgres needed. Refuses to wipe if ISO responses exist (FORCE=1).
- **Migration gotcha:** `audit_responses` had TWO status CHECK constraints (`audit_responses_status_check`
  AND an older `chk_audit_responses_status`) — BOTH must be dropped before adding the OFI-enabled one,
  else OFI 500s. Migration 015 handles both. Apply DDL via `psql -U postgres` + `GRANT … TO protecther_app`.
- **Phase 2 (shipped 2026-09-17, migration 016):** ISO 19011 **audit-plan fields** on `audits`
  (`objective`, `audit_criteria`, `auditee`, `department` — all nullable; set in New Audit's Review
  step for ISO, editable via updateAudit, shown in the audit header) AND a dedicated **ISO Word report**.
  `exportToWord` branches by family: ISO audits call `buildIsoWordReport` — audit-plan header +
  Summary of Findings (Conforming / Nonconformity Major+Minor / OFI / N/A / Conformance %) +
  Conformance-by-Clause + Detailed Checklist by Clause (Clause · Question · Objective Evidence · Status
  · Observation) + Nonconformities (severity + photos) + Opportunities for Improvement + auto-written
  Conclusion + Auditor/Auditee Sign-Off. EHS report path unchanged. **All three main exports now have
  ISO variants (2026-09-17):** `exportToWord`→`buildIsoWordReport`, `exportNCReport`→`buildIsoNcReport`
  (A3 findings w/ Major/Minor severity + OFI list), `exportNCExcel`→`buildIsoNcExcel` (Type column +
  clause + photos); each branches by the audit's `checklist_type` family. EHS exports untouched. The
  follow-up **close-out report** (`followup.controller.ts`) is standard-aware too — EHS-only stays
  byte-identical; any ISO NC → ISO wording (Nonconformity, Major/Minor, standard shown). **All audit
  exports are now ISO-aware.**
- **Phase 3 (shipped 2026-09-17, migration 017):** **Audit Programme / annual schedule.** New table
  `audit_programmes` (project_id, package_id, checklist_type, planned_date, lead_auditor_id, notes,
  status Planned|Completed|Cancelled, audit_id link). `programme.controller.ts` + `/api/v1/audit-
  programmes` (Super Admin + PMC Head): list derives **Overdue / In Progress / Completed** from
  planned_date + the linked audit's status; create/update/delete. `createAudit` accepts an optional
  `programmeId` and links the new audit back. Frontend: `AuditProgramme.tsx` (sidebar "Audit
  Programme", `/programme`) — schedule table with status badges, Plan-Audit dialog, and Start/Resume
  which opens `NewAudit` prefilled via `?packageId=&type=&programmeId=` query params.
- **Phase 4 (shipped 2026-09-17, no migration — read-only):** **Audit Analytics** dashboard.
  `analytics.controller.ts` + `GET /api/v1/audit-analytics/quality?type=` (Super Admin + PMC Head,
  project-scoped): summary (audits, avg conformance, total NC/OFI), NC+OFI **by clause**, **repeat
  nonconformities** (same non-custom checkpoint marked NC in >1 audit, via COUNT(DISTINCT audit_id)>1),
  and **conformance-% trend** per audit. Frontend `QualityAnalytics.tsx` (sidebar "Audit Analytics",
  `/analytics`): standard picker + summary cards + NC-by-clause bar chart + conformance line chart +
  repeat-NC table (Recharts). Works for any standard (defaults ISO9001).
- **Multi-standard roadmap COMPLETE (Phases 1-4).** Four standards live: EHS, ISO 9001, ISO 45001,
  ISO 14001. **ISO 45001 + ISO 14001 loaded 2026-09-17** via `seed-iso-checklists.ts` (data only — no
  migration/code change; ensures the checklist_types rows + seeds each standard's categories). Counts:
  ISO 9001 = 166 items / ISO 45001 = 107 / ISO 14001 = 138. CAVEAT: ISO 14001 clauses 9.1.2/9.2/9.3/10
  were reconstructed from the ISO 14001:2015 standard (the source PDF pages 5-6 were image-only and
  didn't extract) — clauses 4-9.1 are from the client PDF. To add another standard: extend
  `seed-iso-checklists.ts` (or copy the pattern) with its data — nothing else needed.

### Sections (Project → Section → Package) — migrations 019-020 [shipped 2026-09-29]
Real jobs (metro, roads, data centres, high-rise, oil rigs …) are ONE project split into parts, each
given to ONE contractor; previously the client created a separate project per contractor. The UI word
is always **"Section"** (the user asked to keep it; no km/area field — removed on request).
- **Section** = code + name + **contractor** + **standards required** (default for its packages).
  Packages live inside a section and the **same package codes repeat in every section**.
- **Contractor shown** = package's own contractor if set, else the section's (`contractorDisplay`).
- **Standards**: effective = package override → section default → all. Enforced server-side in
  `createAudit` and programme create (`utils/checklistTypes.ts` `assertChecklistTypeAllowed`,
  400; NOT exempt for Super Admin — it's a contract rule). New Audit/Programme pickers show only these.
- **Access by section**: User Management → Sections checkboxes. `middleware/auth.ts` unions every
  package of the user's sections into `req.user.packageIds` on each request (a section with no
  packages yet → sentinel `-1` so it never means "full access"). Client correction endpoints use
  `packageIds` (not the single `users.package_id`).
- **Isolation (contractors now share a project)**: `assertPackageAccess`, `assertCAPAAccess`,
  follow-up access checks enforce `packageIds` for scoped users; the **Client** role is blocked from
  dashboard / reports / KPI / maturity routes via `denyRoles('Client')` (project-wide aggregates).
- UI: Project Settings → Packages → **Manage Sections**; package table grouped by section;
  package pickers grouped (`lib/sectionGroups.ts`); reports print `S1 / CODE - Name (Contractor)`.
- PENDING (needs user confirmation of the mapping, backup first): merge the old split projects into
  sections, and the `-Q2/-Q3` packages (C3-S1-Q2, DPJ-Q3 …) into their base package with periods.

### Repeat audits by period (Quarterly / Half-yearly / Yearly) — migration 021 [shipped 2026-09-29]
ONE package is audited again every period; previously the client created a new package per quarter
because follow-ups were per package.
- Frequency per package **per standard** (package dialog "How often is it audited?"). Year start per
  project (General tab "Year starts in"; clients differ — Apr = Indian FY, Jan = calendar).
- `audits.period_frequency / period_index / period_year` (NULL = one-off). Labels: `Q2 FY 2026-27`
  (Apr start) or `Q2 2026` (Jan start) — `backend/src/utils/periods.ts` (unit-tested) and its copy
  `frontend/src/lib/periods.ts` (keep in sync).
- New Audit pre-fills the current period (auditor can change). **One audit per package + standard +
  period** (409, Super Admin exempt).
- **Follow-ups + close-out are PER AUDIT**: `followup_rounds.audit_id` NOT NULL, UNIQUE(audit_id,
  round_no), max 2 rounds per audit. Follow-ups page: Package → **Audit / Period** picker. Close-out
  file `Close-Out-<sec-pkg>-<period>.docx`. Old package-level follow-up routes were removed.
- Deploy script for 019-021 in one transaction: `backend/src/database/migrations/deploy-019-021.sql`
  (idempotent; includes GRANTs). Prod had 0 followup_rounds, so no backfill was needed.

### Remove Sub-section (bulk RM + restore) — migration 014
On the audit page, each sub-section header (A, B, C…) has a **Remove** button (auditor/PMC/PM/
Super Admin; blocked once Approved/Pending Review — gated by `canEditItems`). It bulk-marks every
item in that sub-section `RM` (excluded from reports/compliance) in one click, greys/collapses the
section, and flips the button to **Restore**.
- **Option A restore (restore-to-prior):** on Remove, each item's current status is snapshotted
  into `audit_removed_sections.prior_statuses` (`{ "<audit_item_id>": "C"|"NC"|"NA"|"NV"|null }`,
  null = was blank). Restore puts each item back to EXACTLY that status; blank items (null) have
  their RM row deleted → back to unanswered. Survives page reload (state is in the DB, not just
  local). A row in `audit_removed_sections` = that section is currently removed (drives the greyed
  header + Restore button; returned as `removedSections: number[]` on `GET /audits/:id`).
- **Backend** (`audit.controller.ts`, both `authorize(...auditWriteRoles)`):
  `POST /audits/:id/sections/:sectionId/remove` (idempotent — re-removing is a no-op, never
  overwrites the snapshot) and `.../restore`. The item set removed = the audit's effective checklist
  for that section (master items `effective_from <=` audit date + this audit's custom points, in a
  selected category). Both recompute compliance via the shared `recomputeAuditCounts` and log each
  change to `audit_response_history`.
- **Frontend** (`AuditExecution.tsx`): `handleRemoveSection`/`handleRestoreSection` call the API then
  invalidate `['audit']` + `['auditResponses']`; the responses-init effect re-syncs local state
  (now also clears on an empty refetch, so a restore-to-empty section leaves no stale RM rows).
- GOTCHA: the new table needs an explicit `GRANT … TO protecther_app` on prod (the app connects as
  the least-privilege role, which has no access to a table freshly created by `postgres`).

### Error Log (built-in error recorder) — migration 013
`Settings → Error Log` (`/settings/errors`, Super Admin only). Self-hosted error capture (no
external service, nothing leaves the box), into `error_logs`.
- **Backend 500s:** `middleware/errorHandler.ts` now always logs the stack (was dev-only) AND calls
  `recordServerError` for `statusCode >= 500` (records message, stack, method, url, user, ip). Expected
  4xx (auth/validation) are NOT recorded. The insert is **fire-and-forget + self-catching** — a
  logging failure (e.g. DB down) can never affect the response.
- **Frontend crashes:** `ErrorBoundary` + global `window` `error`/`unhandledrejection` handlers
  (`main.tsx`) call `reportClientError` (`lib/reportError.ts`) → `POST /errors/client`. Uses plain
  `fetch` (NOT the axios instance, to avoid recursion), 1s-throttled. Endpoint is public with
  best-effort user attribution from the bearer token; always returns 204.
- **Viewer:** `GET /errors` (Super Admin) — paginated, filter by `source` (backend|frontend),
  expandable stack traces (`ErrorLog.tsx` + `error.controller.ts`).
- Prod backups are verified restorable (test-restored the daily dump into a throwaway DB — all key
  table counts matched).

### Activity Log (Super Admin monitoring) — read-only, no new writes
`Settings → Activity Log` (`/settings/activity`, Super Admin only). Answers "which auditor is doing
what" by aggregating data the app ALREADY records — it does NOT write to `audit_logs` (that table
stays dormant; this was the deliberate "Layer 1" scope).
- **Backend** (`activity.controller.ts` + `/activity` routes, both `authorize('Super Admin')`):
  - `GET /activity` — a UNION timeline of: checkpoint edits (`audit_response_history`: actor,
    old→new status, time, IP) + audit lifecycle (`audits`: created / submitted / approved / rejected).
    Filters (all optional, nullable-param style `$1::int IS NULL OR …`): `userId, projectId,
    packageId, action, from, to`; paginated. NOTE: the count is over the full UNION (~378k rows on
    prod) — fine now, watch if it gets slow.
  - `GET /activity/summary` — per active **Auditor**: last active, edits today, edits this week,
    audits in progress. Edit counts = `COUNT(DISTINCT response_id)` = **distinct checkpoints touched**
    in the period (NOT raw `audit_response_history` row count, which is save-volume — one row per
    response per save).
- **Frontend** (`ActivityLog.tsx`): clickable auditor summary strip (click a card → filters feed by
  that auditor) + the filter dropdowns + paginated table. Package dropdown loads the chosen
  project's packages via an explicit `X-Project-Id` header.
- **Timezone (verified correct):** DB timezone is `Asia/Calcutta`; `changed_at` etc. are `timestamp
  WITHOUT time zone` storing **IST wall-clock**. node-postgres reads them in the **Node process's
  local TZ** (the box is IST), so JSON serializes to correct UTC (`…Z`), and the frontend renders in
  the **device's** timezone → an IST device shows the true IST time (traced 17:02 IST edit → API
  `11:32:52Z` → phone `17:02`). CAVEAT: this correctness depends on the **server staying in IST** —
  if the box's OS timezone ever changes, the naive stored timestamps shift. Not UTC-safe by design.

### Multi-Project Support
- Frontend sends `X-Project-Id` header with every request
- Users assigned to projects via `user_project_assignments` table
- Each user has one default project (`is_default=true`)
- Super Admin sees all projects; others filtered by assignment
- **`X-Project-Id` header rule (`services/api.ts` request interceptor):** the interceptor sets
  `X-Project-Id` from the globally-selected project (top dropdown / `appStore.currentProject`)
  ONLY IF the request didn't already set the header. Pages that operate on a specific project
  by URL — `ProjectSettings.tsx` (list/create packages, manage users) — pass an explicit
  `X-Project-Id: <urlProjectId>` and MUST NOT be overridden. Regression history (2026-07): the
  interceptor used to overwrite the header unconditionally, so on Project B's settings page you'd
  see/create packages under whatever project the top dropdown had (Project A) — packages got
  filed under the wrong project and an assigned auditor saw an empty project. Keep the
  "don't override an explicit header" guard. Belt-and-suspenders: ProjectSettings also sends
  `projectId` in the create-package BODY (backend `createPackage` prefers body over header).
- **Package by-id read scoping (IDOR):** `getPackageById`, `/:id/audits`, `/:id/kpis` call
  `assertPackageAccess` — Super Admin: any project; others: must be assigned to the package's
  project (`user_project_assignments`) or own it (Client `package_id`), else 403. Mirrors the
  `getAllPackages` access model. Without this, any authenticated user could read another
  project's package metadata/audits/KPIs by guessing a numeric id.

## Rate Limiting
- General API: 100 requests/minute
- Auth endpoints: 5 requests/minute
- File uploads: 10 requests/minute

## Test Credentials (after seeding)
| Role | Email | Password |
|------|-------|----------|
| Super Admin | admin@protecther.in | admin123 |
| PMC Head | pmchead@protecther.com | demo123 |
| Package Manager | manager.c2@protecther.com | demo123 |
| Auditor | auditor1@protecther.com | demo123 |

## Environment Setup

Backend requires `backend/.env` (copy from `.env.example`):
```
# Database
DB_HOST=localhost
DB_PORT=5432
DB_NAME=protecther_audit
DB_USER=postgres
DB_PASSWORD=your_password

# JWT
JWT_SECRET=your-secret-key
JWT_EXPIRES_IN=24h

# CORS (comma-separated for multiple origins)
CORS_ORIGIN=http://localhost:3000

# Email (for CAPA notifications)
EMAIL_ENABLED=false
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your-email@gmail.com
SMTP_PASS=your-app-password
SMTP_FROM=PROTECTHER Audit Panel <noreply@protecther.com>

# App
PORT=5000
NODE_ENV=development
APP_URL=http://localhost:3000
UPLOAD_DIR=./uploads
MAX_FILE_SIZE=10485760
```

Frontend uses `VITE_API_URL` env var (defaults to `/api/v1`).

### Secrets & Database Roles

- **`backend/.env` is the single source of secrets** (DB password, JWT secret, SMTP).
  It is gitignored and **must never be committed**. On the prod host it is ACL-locked to
  the run-as account + SYSTEM only (`icacls .env /grant "<host>\IT:(M)"` and SYSTEM:(F),
  inheritance removed). The run-as account MUST retain at least read — if only SYSTEM has
  access the backend can't read its own `.env` and fails to start.
- **Least-privilege app role**: the app connects as `protecther_app` (NOT the `postgres`
  superuser). This role has DML only — `SELECT/INSERT/UPDATE/DELETE` on tables and
  `USAGE/SELECT/UPDATE` on sequences, plus `ALTER DEFAULT PRIVILEGES` so new tables inherit
  the grants. It has **no DDL/CREATE** (`CREATE ON SCHEMA public` is revoked from PUBLIC).
- **Migrations and `reload-checklist.ts` run as `postgres`** (they need DDL/TRUNCATE), not
  as the app role. Set `DB_USER=postgres` (and its password) in the shell for those runs.
- **`.pgpass`** (`%APPDATA%\postgresql\pgpass.conf`) holds the postgres + app passwords for
  CLI tools (pg_dump/psql in the .bat scripts); it is ACL-locked to the owner.
- Rotating secrets: update `backend/.env` (+ `.pgpass` if the DB password changed), then
  restart backend. Rotating `JWT_SECRET` invalidates all existing tokens — **all users must
  re-login**.

## Deployment

### Production URLs
- **Frontend**: https://audit.protecther.in (local :3000)
- **API**: https://api-audit.protecther.in (local :5000)

### Staging URLs
- **Frontend**: https://staging-audit.protecther.in (local :3001)
- **API**: https://staging-api-audit.protecther.in (local :5001)
- Staging runs from the **current working tree** (whatever branch is checked out) via
  `start-staging.bat`, against a separate DB `mahsr_safety_staging`, so changes can be
  tested through the real tunnel before merging/deploying to prod.
- `refresh-staging.bat` rebuilds `mahsr_safety_staging` as a fresh copy of production
  (dump prod → drop+recreate staging → restore). Rebuild the staging frontend after a
  UI change: `cd frontend && npx vite build --mode staging --outDir dist-staging --emptyOutDir`
  (uses `frontend/.env.staging`, which points at the staging API hostname — no secrets).

### Frontend build is CODE-SPLIT (React.lazy per route)
`App.tsx` lazy-loads every page (`lazyPage(() => import(...), 'XPage')`); only Login/ResetPassword
stay eager. Suspense boundary is around `<Outlet/>` in `MainLayout` (header/sidebar stay, spinner in
content area). Result: entry bundle ~529 KB (170 KB gzip) vs the old ~1.9 MB monolith; the export
engine (docx/xlsx/pdf, ~670 KB) and charts (~570 KB) load only on demand. Prod build → `dist_new`,
then `robocopy dist_new dist /MIR` (PowerShell — Bash mangles /MIR).
- **DEPLOY-VERIFY GOTCHA:** the build emits TWO files matching `index-*.js` — the real **entry**
  (referenced by `index.html`) AND a lazy code chunk Vite names `index-<hash>.js` (from a module
  named `index`). So DO NOT verify with `Get-ChildItem index-*.js | Select -First 1` (it may grab the
  chunk). Verify the **entry** by comparing what `dist/index.html` references vs `dist_new/index.html`
  vs the live tunnel (`curl … | grep index-…\.js`). All three should match the entry hash.

### Infrastructure
- Hosted on Windows machine with Cloudflare Tunnel
- Tunnel config: `C:\Users\IT\.cloudflared\config.yml` (ingress for all 4 hostnames above)
- Tunnel name: `mahsr-safety`

### Uptime Monitoring — LIVE (UptimeRobot, set up 2026-08-12)
External "is it down?" monitoring is configured and **verified end-to-end** (a real Stop-Service test
fired the DOWN + UP emails). Two monitors, 5-min checks, free tier:
- **Frontend** — HTTP(s) monitor on `https://audit.protecther.in/login`.
- **API health** ⭐ — **Keyword** monitor on `https://api-audit.protecther.in/health`, alert when
  keyword `ok` is MISSING. This is the important one: the frontend is served by a SEPARATE static
  server (`serve dist` :3000), so it can be green while the backend API/DB is down — only the API
  monitor catches a backend outage.
- Alerts email to the configured contact (verified). Catches machine/tunnel/internet-down (which the
  self-hosted service can't self-report); backend *crashes* are already auto-handled by the Windows
  service. Setup guide: `MONITORING-SETUP.md` (+ on the NAS).

### Backend runs as a Windows SERVICE (`protectherbackend.exe` / display "PROTECTHER-Backend")
The prod backend (:5000) is a Windows service (installed via `setup-backend-service.ps1`, wraps
`node dist/index.js` with **node-windows**). Automatic start on boot + **auto-restarts on crash**.
- **Restart after a backend deploy:** `Restart-Service protectherbackend.exe` — the IT account was
  granted start/stop rights (`grant-service-restart.ps1`, one-time), so this works **non-elevated**
  (no more elevated force-kill dance; the assistant can run it directly). Frontend + tunnel untouched.
- `.env` is loaded by ABSOLUTE path (`index.ts`: `dotenv.config({ path: __dirname/../.env })`) so it
  works regardless of the service's cwd. Service runs as LocalSystem; `.env` grants SYSTEM:(F).
- `boot-start.bat` NO LONGER starts the backend (the service owns it) — only frontend + tunnel fallback.
- Reverse it: `node service\uninstall-backend-service.js` (admin), then boot-start.bat resumes launching it.
- Legacy `restart-backend.ps1` (the old admin force-kill restart) is superseded by `Restart-Service`.

### Startup/Shutdown Scripts
```bash
start-protecther.bat          # Manual BUILD + (re)start of frontend (:3000). Backend is now the service.
boot-start.bat                # Headless start of frontend + tunnel fallback at boot (PROTECTHER-AutoStart
                              #   task). Backend is the service now (not started here).
stop-protecther.bat           # Stop frontend/tunnel procs (backend = Stop-Service protectherbackend.exe)
start-staging.bat             # Start staging backend (:5001) + frontend (:3001) from working tree
refresh-staging.bat           # Rebuild staging DB as a fresh copy of production
```

### Database Backup
```bash
backup-database.bat           # Backup mahsr_safety to backups/ (custom-format .dump)
restore-database.bat <file> [target_db]   # Restore a .dump/.sql; optional throwaway target
```
- Both scripts run as the **`postgres`** superuser (backup must be complete; restore needs
  DDL). The password comes from `pgpass.conf` via `PGPASSFILE` (the absolute IT-profile path
  is hardcoded so it also works when run as SYSTEM). The app role `protecther_app` is NOT used.
- Backups stored in `C:\PROJECTS\PRO-NHRCL\backups\` as `mahsr_safety_<timestamp>.dump`.
- Retention: routine dumps older than 7 days are auto-deleted; **manual `*_PRE_*.dump` safety
  dumps are kept indefinitely** (the cleanup mask only matches year-prefixed routine files).
- Restore a dump into a throwaway DB to verify it (does not touch prod):
  `restore-database.bat mahsr_safety_<ts>.dump mahsr_safety_restoretest`
- **Off-site copy:** each dump is also copied to `\\PLLP_NAS\Protecther\IT\PROTECTHER-Audit-Backups`
  (30-day retention there) so a local disk loss doesn't take the backups with it.
- Daily backup runs via the `PROTECTHER-Database-Backup` scheduled task (02:00), installed by
  `setup-autostart.ps1`. GOTCHA: the NAS copy only works when the task runs as the **IT user**
  (SYSTEM reaches the network as the machine account, which the NAS share rejects). Run
  **`set-backup-account.ps1`** as admin (prompts for the IT Windows password once) to switch the
  task to the IT account; it then test-runs and confirms a file lands on the NAS.

### Auto-Start on Boot
`setup-autostart.ps1` (run ONCE, as Administrator) makes the stack survive an unattended
reboot — no interactive login required:
- **cloudflared** is installed as a Windows **service** (LocalSystem, Automatic). GOTCHA:
  cloudflared's bare `service install` registers the exe with NO arguments, so the service
  never runs the tunnel → all hostnames return **Cloudflare 530**. The service command line
  MUST be `cloudflared.exe --config C:\Users\IT\.cloudflared\config.yml tunnel run` (set via
  `sc config Cloudflared binPath= ...`). `setup-autostart.ps1` now enforces this. If the
  service is broken/stuck "Stop Pending", run **`fix-cloudflared-service.ps1`** as admin — it
  force-kills the hung process, applies the correct binPath, and verifies the site serves 200
  before stopping any fallback tunnel. (`boot-start.bat` also starts the tunnel as a fallback
  if the service isn't running, so a reboot still comes up.)
- **`PROTECTHER-AutoStart`** scheduled task runs `boot-start.bat` **At startup** as the `IT`
  account with **S4U logon** ("run whether logged on or not", no stored password, local
  resources only — which is all the app needs). 30s start delay + restart-on-failure.
- **`PROTECTHER-Database-Backup`** task (daily 02:00, SYSTEM) — see above.
- It also removes the old login-only Startup-folder shortcuts so the app isn't double-launched.

Verify after a reboot: `Get-Service cloudflared`, `Get-ScheduledTask PROTECTHER-AutoStart`,
and `Get-Content logs\boot.log -Tail 6`. (The legacy `create-startup-shortcut.vbs` /
`setup-backup-scheduler.bat` are superseded by `setup-autostart.ps1`.)

### Adding New Subdomains
```bash
cloudflared tunnel route dns mahsr-safety <subdomain>.protecther.in
```

## Conventions

- All API routes use `/api/v1/` prefix
- Protected routes require JWT in `Authorization: Bearer <token>` header
- Multi-project: Frontend sends `X-Project-Id` header with requests
- File uploads stored in `backend/uploads/` (images, PDFs, docs up to 10MB)
- Audit checklist (28 categories / ~871 items) is loaded from the MAHSR V5 workbook via `npx ts-node src/database/reload-checklist.ts` (clean reload). `seed.ts` does NOT seed the checklist.
- Auditors can add ad-hoc checkpoints during an audit (`POST/PUT/DELETE /audits/:id/custom-items`, shown as "Added") and exclude items with the RM status — both scoped to a single audit
- Path aliases: Frontend uses `@/*` for `src/*`, Backend uses `@/*` for `src/*`
- Passwords hashed with bcryptjs (salt: 12)
- All delete operations are soft deletes (status='Deleted' or is_active=false)
- Audit responses auto-save with change history tracking
- React Query polling: Dashboard 60s, Notifications 30s
