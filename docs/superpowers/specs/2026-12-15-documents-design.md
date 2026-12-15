# Documents — design

## Intent
One private place for the user's PDFs, Word files, Markdown, notes and scans, filed by bucket, so the material their agents plan from (training block, study guide, bloodwork, client SOW) lives next to the plans. Muse reads only what the user allows.

## Goals
- Upload, list, filter (bucket, kind), pin, preview, rename, re-file and delete documents, on desktop and iPhone.
- Write Markdown notes in the app (kind `note`).
- Scan on iPhone: camera capture saved as an image document (kind `scan`).
- Per-document "Agents can read this" switch, off by default.
- Agent API: list allowed documents; read a note/Markdown as text; get a short-lived private link to any other allowed file.

## Non-goals
- Text extraction from PDF/Word (later, if Muse struggles — approach 3).
- In-app Word preview (no new libraries; Word files open in a new tab via a signed link).
- Edge detection / multi-page PDF assembly for scans (native iPhone work, later).
- Sharing documents with other people; version history.

## Anti-goals
- A document ever reachable by another account, or by an agent when its switch is off.
- Public, long-lived links to files.

## Constraints
- Stack fixed (CLAUDE.md): Supabase Storage + Postgres, React, no new client libraries.
- RLS on every table (`user_id = auth.uid()`); storage objects under `<user_id>/…` with owner-only storage policies; new table added to the BOLA test.
- Agent API stays on `own()` / `insertOwn()` helpers; every write logged in `agent_actions`.
- Palette never punishes; 44px targets; both themes.

## Approaches
1. **Signed link (picked):** the API returns a private link that expires in 5 minutes for allowed PDF/Word/scan files; notes and Markdown come back as text. Works now, no libraries, Muse reads the original. Depends on Muse opening those file types.
2. Extract text on upload: reliable text for any agent, but needs a parsing library on the server and OCR for scans.
3. Both: 1 now, 2 later if needed.
User picked 1. Confirmed with Muse (2026-12-15): it reads PDFs (text; image-only PDFs visually), .docx (text), photos of paper (reads the image) and text/Markdown (exact), provided the link serves the file itself — not a login, preview page or expired link. Supabase signed URLs serve the raw object, so this holds; the 60-second expiry means the API must be called right before Muse opens the link.

## Decided how
- **Storage:** private bucket `documents`, object path `<user_id>/<document_id>/<file name>`; 25 MB per file; allowed types: pdf, docx/doc, md/txt, png/jpg/heic/webp.
- **Table `documents`:** id, user_id, bucket_id (nullable = unfiled), title, kind (`pdf | word | markdown | note | scan`), storage_path (null for notes), body (text, notes and Markdown only), mime_type, size_bytes, pinned, agents_can_read (default false), added_by (`you` or the api key name), created_at, updated_at. Markdown uploads: text stored in `body` as well as the file.
- **Desktop page** `/documents` (rail item): filters (buckets, kinds), Pinned row, table of all files (name, kind, bucket, added by, updated), preview side panel (PDF/scan inline, note/Markdown as text, Word → "Open"), agent switch, linked bucket.
- **iPhone:** Files tab (replaces nothing; Training moves under More if needed — builder's call within the 5-tab bar), Scan / New note / Upload buttons, kind chips, recent list; scan uses `<input type="file" accept="image/*" capture="environment">`.
- **Agent API:** `GET /v1/documents` (allowed only; metadata), `GET /v1/documents/{ref}` (note/Markdown/text → `body`; others → `url`). Read-only in this build: agents can't add or change documents, so `added_by` is always `you` for now (kept for later agent writes).
- **Link lifetime (my call):** signed links expire after **60 seconds**, not 5 minutes, so turning the switch off cuts access within a minute. A link can't be revoked once issued; 60 s is the accepted window.
- **Kinds (my call):** `.pdf` → pdf; `.docx/.doc` → word; `.md/.txt` → markdown (text also in `body`); images, from camera or desktop → scan; written in the app → note. No `file` kind.
- **Editing (my call):** only notes are editable in the app. Markdown/text uploads are read-only; `body` is copied from the file once at upload, so the two never drift. "Open" returns the original file; the API returns `body`.

## Left to the builder
Exact layout details within the designs on the canvas; Markdown rendering in the preview (plain, minimal formatting without a library); upload progress UI; how the 5-tab iPhone bar fits Files.
