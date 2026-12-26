# Changelog

All notable changes to **Agro-Biotech LIMS** are documented in this file.

## [1.0.0] - 2026-12-26

First stable open-source release under GNU AGPL-3.0 (`AGPL-3.0-only`), covering schema migrations `001`–`041`, Phases 1–4B, and full Turkish/English UI & PDF localization.

### Added
- **Phase 1 — Visual Storage & Sample Lineage (`032`–`033`):**
  - Visual storage container grid and 96-well plate map management (`storage_containers`, `storage_positions`).
  - Sample lineage graph, aliquoting, and pooling workflows (`sample_lineage`).
- **Phase 2 — Labels, Bilingual PDF/CoA, Optional E-Signature, Notifications & Bulk CSV Imports (`034`–`035`):**
  - Barcode (Code128), QR, DataMatrix, and Zebra ZPL II (`^CI28` UTF-8) label generation and quick-scan lookup.
  - UTF-8 Turkish and English PDF report and Certificate of Analysis (CoA) generation with specification checks.
  - ISO/IEC 17025 Clause 7.11 data control support (optional e-signature) with configurable enforcement policies and immutable `audit_logs`.
  - Unified notification center and background bulk CSV import jobs.
- **Phase 3A — Worklists & Instrument File Parsers (`036`):**
  - Batch worklists, 96-well batch result entry with well-collision guards, and commit-to-dataset workflows.
  - Template-based instrument file parsers for CSV/TSV/plate exports.
- **Phase 3B — Media Recipes, Contamination Analytics & Spatial Layouts (`037`–`038`):**
  - Plant tissue-culture media recipes, preparation lots, and contamination rate analytics.
  - 2D greenhouse and field spatial plot maps (`experiment_spatial_layouts`).
- **Phase 4A — OpenAPI 3.1, PATs, Webhooks, SMTP & Scheduler (`039`):**
  - OpenAPI 3.1 specification endpoint and built-in interactive API docs viewer.
  - Scoped Personal Access Tokens (PAT), HMAC-signed webhooks with SSRF guards, SMTP notifications, and scheduled tasks.
- **Phase 4B — Resource Reservations & Optional Molecular Biology Module (`040`–`041`):**
  - Room, growth-chamber, cabinet, and equipment recurring reservations with `.ics` (iCalendar) export.
  - Optional Molecular Biology module covering primers (bp, GC%, Tm calculation), plasmids/vectors, constructs, and links to plant materials, samples, and experiments.
- **Full Turkish / English Localization & Live QA Fixes:**
  - Complete runtime TR/EN localization across core shell, laboratory modules, data/quality/discipline modules, admin panels, modals, drawers, and generated PDF/CoA outputs.
  - Dual light/dark theme and bilingual Playwright live QA fixes.

### Changed
- Bumped workspace packages (`root`, `backend`, `frontend`, `desktop`), lockfile, runtime version fallbacks, and deployment guides from `1.0.0-rc.7` to `1.0.0`.
- Updated `README.md` with English and Turkish v1.0.0 capability summaries covering migrations `001`–`041` and all distribution modes (Docker/Web, macOS arm64 `.dmg`, Windows 10/11 offline `.zip`).

## [1.0.0-rc.7] - 2026-12-25
- Added admin project creation and editing endpoints (`POST /api/v1/projects`, `PATCH /api/v1/projects/:id`) with automatic `project_lead` PostgreSQL RLS assignment and right-drawer UI flows.
- Standardized dual-theme drawer/modal form styling, 2-column grids, sticky footers, and resolved `1280×800` overflow issues.

## [1.0.0-rc.6] - 2026-12-25
- Initial GNU AGPL-3.0 open-source release with unrestricted modules, zero-R-dependency descriptive data summaries, inline SVG charts, tidy CSV/TSV exports, and updated dual-theme UI.
