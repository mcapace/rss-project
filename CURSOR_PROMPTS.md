# CURSOR_PROMPTS.md — Build sequence for the Digital Edition RSS Platform

Run these in order, one Cursor agent session per step. Every prompt assumes
PLATFORM_SPEC.md and the worker/ folder are already in the repo root, and
worker/process-issue.yml has been moved to .github/workflows/.

Before Step 1 (manual, not Cursor):
- [ ] Move worker/process-issue.yml -> .github/workflows/process-issue.yml
- [ ] GitHub repo secrets: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY,
      AWS_REGION, S3_BUCKET, ANTHROPIC_API_KEY, SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY
- [ ] Vercel env vars: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
      AWS keys + region, S3_BUCKET, GITHUB_TOKEN (repo scope),
      GITHUB_REPO=mcapace/rss-project, ADMIN_PASSWORD
- [ ] S3 bucket CORS: allow PUT from your Vercel domain + localhost:3000,
      allow GET from *

---

## Step 1 — Design system and app shell

```
Read PLATFORM_SPEC.md for context on what this platform does.

Establish the visual design system for this app and refactor the layout
around it. This is an internal publishing tool for a premium magazine
company (Wine Spectator, Whisky Advocate, Cigar Aficionado, Market Watch),
so it should feel editorial and expensive, not like a generic admin
dashboard.

Direction:
- Keep the existing dark theme but refine it: near-black background
  (#0A0A0B), elevated surfaces (#141416), hairline borders
  (rgba(255,255,255,0.08)), never pure white text (use #EDEDED / #9A9AA0
  for secondary).
- One accent per brand, used sparingly (status dots, active states, the
  primary button): MW #C9A227 (gold), WS #8E2C35 (bordeaux), CA #7A5C3E
  (tobacco). Store these in a brands config object.
- Typography: a display serif for page titles and issue names (use
  next/font with Fraunces or Playfair Display), Inter for UI, JetBrains
  Mono for feed URLs, keys, and stats. Generous letter-spacing on small
  uppercase labels.
- Spacing: airy. 8pt grid, max-w-6xl centered content, cards with 24px
  padding and 12px radius. No drop shadows; use borders and subtle
  background elevation instead.
- Motion: 150ms ease transitions on hover/focus only. No gratuitous
  animation.

Build: a root layout with a slim top nav (wordmark "Editions" in the serif,
links: Issues, New Issue, Reader), a shared <Card>, <Button> (primary /
ghost variants), <StatusBadge> (queued/processing/published/failed with
brand-colored dot and subtle pulse while processing), and <BrandMark>
(small colored square + brand initials) in components/ui. Restyle the
existing feed reader pages to use these components so the whole app is
coherent. Show me the shell with placeholder pages for /admin and
/admin/new.
```

## Step 2 — Database schema

```
Read PLATFORM_SPEC.md, section "Supabase schema". Create the SQL migration
exactly as specified (issues, articles, article_images, issue_status enum)
in supabase/migrations/, plus a typed Supabase client helper in lib/ using
@supabase/supabase-js: a server-side client with the service role key
(never imported into client components) and generated TypeScript types for
the three tables. Simplification for this build: the worker publishes
directly, so treat 'review' as unused; the flow is queued -> processing ->
published | failed. Give me the SQL to paste into the Supabase SQL editor
as well.
```

## Step 3 — Upload flow (the BlueToad-replacement moment)

```
Read PLATFORM_SPEC.md. Build the New Issue flow at /admin/new, gated by a
simple password check against ADMIN_PASSWORD (httpOnly cookie set via
/api/login; redirect unauthenticated /admin/* traffic to a minimal login
screen styled per our design system).

The form, on one elegant card:
- Brand: three large selectable tiles using <BrandMark> (MW / WS / CA),
  not a dropdown.
- Issue ID (e.g. 2026-09) and Issue label (e.g. "September 2026").
- TOC pages, default "3,4", small helper text "printed pages holding the
  table of contents".
- PDF dropzone: full-width, dashed hairline border, drag-and-drop + click,
  accepts .pdf up to 500MB, shows filename and size once selected.

On submit:
1. POST /api/upload-url {brand, issueId, filename} -> returns a presigned
   S3 PUT URL for key pdfs/inbox/{brand}-{issueId}.pdf (use
   @aws-sdk/client-s3 + @aws-sdk/s3-request-presigner, 30 min expiry).
2. PUT the file directly from the browser with XMLHttpRequest so we get
   real progress events; render a thin gold progress bar with percentage.
   The PDF must never pass through a Next.js route.
3. On upload success, POST /api/process {brand, issueId, issueLabel,
   tocPages, pdfKey} then redirect to /admin/[issueUuid].

Handle failures at each stage with an inline error state on the card, not
alerts.
```

## Step 4 — Processing trigger + status page

```
Read PLATFORM_SPEC.md. Two parts:

1. /api/process (server route, service-role Supabase client): insert the
   issues row with status 'queued', then trigger the GitHub Action via
   POST https://api.github.com/repos/{GITHUB_REPO}/actions/workflows/
   process-issue.yml/dispatches with inputs {issue_uuid, brand, issue_id,
   pdf_key, toc_pages}, using GITHUB_TOKEN. On dispatch success update
   status to 'processing'. Return the issue uuid.

2. /admin/[issueUuid] status page: hero card with the serif issue label,
   <BrandMark>, <StatusBadge>, and created date. While status is
   'processing', poll every 5s (SWR) and show a tasteful three-step
   progress indicator (Extracting -> Segmenting -> Publishing) driven by
   issue.stats when the worker writes it; it's fine for steps to be
   approximate. On 'published': swap in a success state showing the feed
   URL in JetBrains Mono inside a copy-to-clipboard field, article count,
   image count (from stats), and two buttons: "Open feed" and "Preview in
   Reader" (links to the existing reader with ?url= prefilled to our feed).
   On 'failed': show issue.error in a red-tinted card with a "Retry"
   button that re-calls /api/process.

Also update worker/publish_db.py's final status write from 'review' to
'published' (one-line change) since this build auto-publishes.
```

## Step 5 — Issues dashboard

```
Read PLATFORM_SPEC.md. Build /admin as the issues dashboard: a clean table
(not cards) listing all issues newest first — columns: brand mark, issue
label (serif), issue id, status badge, article count, created date, and a
right-aligned monospace "Copy feed URL" affordance for published issues.
Row click navigates to /admin/[issueUuid]. Empty state: centered serif
line "No issues yet" with a gold "New Issue" button. Add a subtle filter
row: brand tabs (All / MW / WS / CA). Poll with SWR every 10s so statuses
update live.
```

## Step 6 — The feed endpoint

```
Read PLATFORM_SPEC.md, section "Feed contract" — the output must match it
exactly; sample-feed.xml in the repo is the reference. Build GET
/api/feeds/[brand]/[issue]/feed.xml as a route handler:

- Look up the published issue (404 if missing or not published).
- Load included articles by sort_order, each with included images by
  sort_order.
- Emit RSS 2.0 with the media/atom/dc/wfw namespaces; per item: title,
  link + guid ({cdn or bucket base}/{issue}/article-NNN), dc:creator =
  section, pubDate, description = lead <img> tag followed by the article
  html, fully XML-escaped; one media:content element per image with
  url/type/width/height. Image URLs: https://{S3_BUCKET}.s3.amazonaws.com/
  {s3_key} for now (we'll swap to CloudFront CNAMEs later via env var
  CDN_BASE_{BRAND} if set).
- Headers: Content-Type application/rss+xml; charset=utf-8,
  Cache-Control public, s-maxage=300, stale-while-revalidate=600.
- Build the XML with a small escape helper, no heavy deps.

Add a vitest snapshot test that renders a feed from fixture rows and
asserts the structure against the contract (namespaces present, escaped
description, media:content attributes).
```

## Step 7 — Reader integration + polish pass

```
Two finishing tasks:

1. Preset our own feeds in the existing reader: replace the demo preset
   list with published issues pulled from Supabase (brand mark + issue
   label), so the Reader doubles as feed QA. Keep the custom-URL input.

2. Polish pass across /admin, /admin/new, /admin/[issueUuid], and the
   reader: consistent page headers (small uppercase tracking-wide section
   label above a serif title), focus-visible rings in the brand accent,
   loading skeletons instead of spinners, 404/error pages in the same
   design language, favicon + "Editions" metadata, and a final check that
   nothing client-side imports the service role key. Then give me a
   one-paragraph summary of any spec deviations you made.
```

---

## First real run (after Step 6 deploys)

1. Upload a Market Watch PDF at /admin/new (TOC pages: check the printed
   issue; adjust from the 3,4 default if needed).
2. Watch /admin/[uuid] go queued -> processing -> published (~3-8 min).
3. Open the feed URL, skim titles and images against the printed issue.
4. Paste the feed URL into the migration tool desk where the BlueToad
   contents-rss.php URL goes today.

If article boundaries are off on the first issue, the fix is in
worker/segment.py's two prompts, not in the app — tune them and hit Retry.

---

## Whisky Advocate CMS punch list (December 2026)

From the Whisky Advocate editors' CMS requests on Morweb (Nov 2022 to Dec 2026) checked against this platform. Separate from the build sequence above; the steps are numbered WA 1 to WA 12. Run one Cursor agent session per step, in order. Each step is one branch and one pull request. Each prompt is self-contained: copy everything inside its code block into a new Cursor agent session.

WA steps 1 to 5 are blockers: without them the editors cannot run a print issue's reviews on the new CMS. WA steps 6 to 12 can follow.

---

## WA Step 1 — Publish reviews, and publish or schedule many at once

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problem: editors cannot publish a review from the new CMS. cms_publish_document (supabase/migrations/20261103160000_cms_publishing.sql, redefined in 20261103170000_cms_publish_keep_slug.sql) refuses every kind except article, legacy_record and page ("Only stories and pages publish to the website from here"). So a new review created in /cms cannot go live, and the 89 Whisky Advocate reviews imported as unpublished cannot be republished. Note that 20261103190000_cms_ratings_live.sql already assumes ratings can be published and scheduled; the publish function contradicts it. Glossary, directory and collection entries have the same problem.

On Morweb, editors also had to switch each review live one by one when an issue's Buying Guide went up (often 80 to 130 reviews), and asked for years for a bulk publish.

Do:
1. New migration: let cms_publish_document publish rating, product_review, glossary_entry, directory_entry and collection_entry, with checks that fit each kind. A rating needs a title and a score (metadata.rating.score); it does not need body text. Keep every existing rule: review gates refuse, stale revisions refuse, slug kept unique within the brand and never one an old URL already redirects elsewhere, first publish date kept on republish, a publish revision recorded. Scheduling (publish_at in the future) must work for every kind.
2. Make sure a published or scheduled rating syncs to cms_ratings the same way a save does, and that the public reads (src/lib/wa/live.ts rule) treat a scheduled rating as not live until its time.
3. Publishing panel in src/components/editorial/DocumentWorkspace.tsx: show the kind-appropriate checklist for ratings (score required; price, producer, taster, category recommended).
4. Bulk publish and bulk schedule: the Library's bulk bar (src/components/editorial/Library.tsx, bulkState) currently offers only Send to review, Move to drafts and Unpublish. Add "Publish now" and "Schedule..." (one date and time for the whole selection). Add a server route that takes a list of document ids with their expected revisions and publishes each through cms_publish_document, returning per-document success or the database's message, so one failure does not stop the rest. Show a summary toast ("128 published, 2 need attention") with the failures listed.
5. Library: when filtered to one print issue (?issue=), offer "Select all in this issue".

Done when: an editor can create a rating, fill it in and publish it; can republish one of the unpublished imported ratings; can select an issue's ratings and schedule them all for one time; and scheduled ratings stay off the site, the public ratings API and the facets until that time. Tests cover each kind's publish checks and the bulk route's partial failures.
```

---

## WA Step 2 — Issue as a real field, the Issue filter, and the magazine page

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problem: on Morweb, every new print issue had to be added to the ratings page's Issue dropdown by a developer, often after several reminders, and once an issue (Winter 2026) appeared before its reviews were published. Editors asked to manage issues themselves. Likewise the public magazine page (cover, blurb, collage for each issue) was updated by hand and fell out of date. In the new build, a rating's issue only exists in the exported public/wa/ratings.json (column "issue", values like "Fall 2026"); the review form in DocumentWorkspace.tsx has no Issue field, the Ratings finder (public/wa/finder.html) has no Issue filter, and there is no magazine page.

Note: the existing issues table and issue_uuid on cms_documents belong to print intake (an uploaded PDF). Decide whether to extend that table or add a separate editorial issue list, and explain the choice in the pull request. An issue needs: brand, name ("Winter 2026"), season and year for sorting, on-sale date, cover image, blurb, collage image, digital edition link.

Do:
1. Migration: the issue list, and a link from documents (ratings and stories) to an issue. Backfill: match every Whisky Advocate rating to its issue from the migrated data (the issue names in ratings.json or the rating metadata from Morweb) and report any that do not match.
2. CMS: an Issues page (list, add, edit) for editors and admins, and an Issue picker on ratings and stories. The Library filters by issue.
3. Public site: the Ratings finder gets an Issue filter. An issue is listed only when at least one of its ratings is live (published and due), so scheduling an issue's reviews for 12/15 keeps the issue out of the filter until 12/15.
4. Public site: a magazine page listing issues newest first from the issue list (cover, blurb, link to the digital edition, link to that issue's ratings). Follow the site's conventions in public/wa (WA.BASE for links, site.css appended in its own block).

Done when: an editor adds "Spring 2027" in the CMS, tags reviews with it, schedules them, and the issue appears in the finder's Issue filter and on the magazine page only once the first review is live, with no developer involved.
```

---

## WA Step 3 — The Ratings finder reads live data

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problem: on Morweb, reviews marked published in the CMS sometimes did not appear on the public ratings page. In the new build, the Ratings finder, producer pages (/wa/producers/<name>), search answers and recommendations read public/wa/ratings.json, which docs/architecture/website.md says has no generator in scripts/ ("produced by earlier one-off exports"). A newly published rating gets its own page at /wa/<slug> but does not appear in the finder until someone regenerates the file. Stories already solve this with a live merge (/api/wa/latest and src/lib/wa/live-stories.ts).

Do:
1. Add a generator script for ratings.json and the tasting-note shards (public/wa/notes/*.json) from the CMS, matching the current column list exactly (slug, n, c, s, p, a, pr, by, issue, d, sm, sw, ri, li, img, w) and site.js archive(). Check its output against the current file and report differences (counts by brand and by issue) before replacing anything.
2. Merge newly published ratings live, the way stories are: extend /api/wa/latest (or add a ratings equivalent) with ratings published since the export, in the same row shape, and merge them in site.js wherever ratings.json is read. Keep the takedown rule for ratings (removedRatings).
3. If WA step 2 is merged, include the issue column from the issue link.

Done when: an editor publishes a rating and within about a minute it appears in the finder, its producer page and search, without regenerating any file; and the generator, run on demand, reproduces ratings.json from the CMS.
```

---

## WA Step 4 — Upload new images

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problem: editors cannot add a new image in the new CMS. Media (src/components/editorial/MediaLibrary.tsx, /api/cms/media/library) shows only the migrated Morweb library, and the editor can insert only images already attached to the story or in that library. On Morweb, editors fought image sizing for years (pixelated or stretched images, separate thumbnail and header slots, a PNG bottle shot that rendered low-res).

Do:
1. Upload into the media library from Media and directly from a story or rating (drag and drop or a file picker), through presigned S3 uploads like print intake does. Store one content-addressed copy, detect the focal point, and make the same WebP and AVIF renditions the migrated images get (see docs/architecture/catalog-and-media.md and scripts/rehost-media.ts). Accept JPG, PNG and WebP; reject anything over a sensible size with a clear message.
2. A new image gets the same AI description and search indexing as the migrated ones, so it is findable by content.
3. Ratings: a bottle-shot slot on the rating form that uploads or picks from the library.
4. Media: sort newest first by default, with the option to sort by name.

Done when: an editor uploads a photo while writing a story, sets caption, credit, alt text and crop, publishes, and the site serves it at every layout size; and uploads a bottle shot to a rating the same way.
```

---

## WA Step 5 — The review form: style list, ABV, and an export

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problems from the editors: on Morweb the review category (shown on the site as "Style") was free text, so typing "Blended Scotch" instead of "Blended Scotch Whisky" created a new style, and duplicates piled up in the public Style dropdown. There was never an ABV field; ABV is typed into the title. They also need to export Buying Guide data. In the new build, Category is still free text in DocumentWorkspace.tsx, and the migrated data has 73 styles including duplicates: "Blended  Scotch Whisky" (double space, 21 ratings) beside "Blended Scotch Whisky" (373), "Bourbon/Tennessee" beside "Bourbon/Tennessee Whiskey", "American Malt" beside "American Malt Whiskey". ABV appears in 8,189 of 8,225 rating titles.

Do:
1. A controlled style list per brand (table plus migration), with a pick list on the rating form; admins can add, rename and merge styles. Produce a proposed merge list of near-duplicates for the owner to approve, and apply merges only through the admin action, each as a normal saved revision.
2. An ABV field on ratings (metadata.rating.abv and a column in cms_ratings). A dry-run-by-default script fills it from titles ("..., 46%"), saving through cms_save_document; report titles it could not parse.
3. ABV and style as filters in the CMS ratings search (src/components/editorial/RatingsSearch.tsx) and in the public finder.
4. A ratings export in the CMS (CSV): title, producer, style, score, price, ABV, issue, taster, publish date, URL, filtered by the current search.

Done when: an editor cannot create a new style by mistyping, ABV is a number on every rating it can be read from, and the export opens in a spreadsheet with one row per rating.
```

---

## WA Step 6 — Get a print issue's reviews in

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problem: each issue, editors waited days or weeks for the issue to be loaded into Morweb (through the Bluetoad RSS feed) before they could publish it. The new print intake (worker/, .github/workflows/process-issue.yml, /cms/print) turns the issue PDF into story drafts held for review, but it does not extract the Buying Guide reviews.

Do:
1. Extend the worker to extract reviews from the Buying Guide pages: name, ABV, price, score, style, taster and tasting note, linked to the issue. Create them as rating drafts held by a review gate with the reason "extracted from print", never published, through the existing ingest path (worker/publish_db.py).
2. As a fallback that does not depend on PDF layout, a CSV import on /cms/print for an issue's reviews, with a preview of rows and errors before anything is created.
3. Match producers and tasters to the catalog; flag new ones for the editor instead of creating duplicates.

Done when: an editor uploads the next issue's PDF (or its review spreadsheet), gets its reviews as drafts tied to the issue, checks them, and publishes them in bulk with WA step 1.
```

---

## WA Step 7 — Review gates in the workspace, and the old-site audit

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problem 1: 4,375 Whisky Advocate documents are held by a review gate (about 1,606 articles, 2,579 legacy records, plus pages and directory, collection and glossary entries). Only cms_resolve_review (supabase/migrations/20261101160000_cms_review_resolution.sql) can clear a gate, and docs/architecture/cms.md says no workspace button calls it; an administrator runs it against the database.
Problem 2: editors repeatedly found reviews on the old site that were missing from the Morweb site and asked for a full audit, which was never done. Some were unpublished with no record of who did it.

Do:
1. Review queue (src/components/editorial/ReviewQueue.tsx): a "Clear review" action for admins (and editors if the owner agrees; make it a setting) that calls cms_resolve_review with a required note, singly and in bulk, showing the gate's reasons first.
2. A triage report in the CMS of everything held by a gate, grouped by reason and kind, with counts, so the team can decide what to publish, keep hidden or drop before the domain moves.
3. A review audit report: counts by brand (producer) on the live whiskyadvocate.com ratings, in the Morweb archive (cms_migration_sources) and in the new site, listing each review present in one and missing in another. Note that the old site grouped by distillery and the new one groups by brand. Also list the 89 unpublished imported ratings, flagging obvious test records such as "Map Test - DO NOT DELETE".

Done when: the team can clear gates from the CMS with an audit trail, and the audit report shows, per brand, any review the new site is missing.
```

---

## WA Step 8 — Editor polish

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Small requests editors made on Morweb that the new editor should cover:
- Links: a "Open in new window" toggle on each link in BodyEditor.tsx (the StarterKit link is configured with openOnClick false and no target option), on by default for links to other sites. Keep rel="noopener noreferrer". Make sure src/lib/cms/html.ts sanitizing keeps target="_blank".
- Caption: the image caption in DocumentWorkspace.tsx is a single-line input and long captions cannot be read; make it a multi-line field that grows.
- Summary (dek): allow italics (for magazine names) in the summary, stored safely and rendered on the site, lists and feeds.
- Tags: an admin page to rename and merge tags across documents (for example "Proper Twelve" and "Proper No. Twelve"), each change saved as a revision through cms_save_document, with a dry-run preview of how many documents change.
- Glossary: confirm the full glossary (157 entries) lists and opens in the CMS with no letter cut-off (on Morweb editors could not see entries past "F" while signed in), and that a glossary entry can be published once WA step 1 is merged.

Done when: each item works in /cms and in the demo workspace, with tests where there is logic.
```

---

## WA Step 9 — Pages editors own: standing pages, Top 20, videos

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Problem: on Morweb, editors could not tell how to edit the Contact page and waited two months; the Top 20 is rebuilt by hand every year from a PDF, with several rounds of corrections; and adding the Top 20 videos to the Videos page needed a developer. In the new build, Contact, About, Tools, Guides and the Top 20 are hand-written HTML in public/wa, the Top 20 reads top20.json and top20-films.json, and the Videos page reads videos.json.

Do:
1. Standing pages: make the text of Contact and About editable as CMS pages, using the "Served by site page" mechanism (metadata.page_file) or by rendering them from CMS pages; keep the URLs.
2. Top 20: a Top 20 collection type in the CMS (year, rank, linked rating, why-it-made-the-list copy, video, image) that generates top20.json, plus a reveal schedule per year (sealed countdown to full release) if the current page supports it.
3. Videos: video entries in the CMS (title, provider URL, poster, date, related rating or story) that generate videos.json, so editors add videos themselves.

Done when: an editor changes the Contact page text, adds a video, and edits a Top 20 entry in the CMS, and each shows on the site without a code change.
```

---

## WA Step 10 — Tequila and mezcal

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Editors need a home for tequila reviews and a Tequila section. Proposed structure from the managing editor: Tequila 101 (Basics, How To), News (Dispatches, Insights), Tequila Life (Cocktails, Travel, Food), Reviews, Mezcal. About 20 tequila and mezcal reviews already exist in the data under whisky styles.

Do:
1. Add agave styles (Tequila Blanco, Reposado, Añejo, Extra Añejo, Mezcal, and any the editors name) to the style list from WA step 5, and move the existing agave reviews into them.
2. A Tequila section on the site with that navigation, built from story sections and tags, plus an agave filter in the Ratings finder.
3. Keep whisky-only features (flavor map, distillery globe) from showing agave reviews where they don't fit.

Done when: an editor publishes a tequila review and a tequila story and both appear in the Tequila section.
```

---

## WA Step 11 — Search

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Editors' complaints about Morweb search: the public search's "most recent" ignored the topic, "most relevant" dropped keywords (example: "high proof"), Back from a review lost the search, the price filter capped at $1,000 with no commas, and the CMS search mixed all content types. The new CMS search already narrows by type and finds reviews properly; check and finish the public side.

Do:
1. Public search (public/wa/search.html and the answer route): test "high proof", "smoky Islay under $80", a brand name and an author name; fix relevance where a keyword is ignored, and make Back return to the same results (state in the URL).
2. Ratings finder: add a price option above $200 (and above $1,000), keep prices formatted with commas, and keep filters in the URL so Back and sharing work.
3. CMS ratings search: add issue and style facets once WA steps 2 and 5 are merged.

Done when: each example query returns what an editor would expect, and Back always returns to the same results.
```

---

## WA Step 12 — Accounts and the editor guide

```
Context: rss-project is the in-house CMS (/cms) and Whisky Advocate website (/wa) that will replace the Morweb CMS on whiskyadvocate.com. It is in testing at rss-project-ten.vercel.app. Editors have reported the problems below over several years on Morweb; this work makes sure the new platform covers them.

Before you start, read: AGENTS.md (two agents commit to this repo; follow its rules), docs/architecture/README.md, docs/architecture/cms.md, docs/architecture/data-model.md, and docs/architecture/website.md. This is Next.js 16: read the relevant guide in node_modules/next/dist/docs/ before writing route or proxy code.

Rules for this work:
- These steps are larger than the usual small fixes AGENTS.md describes and most add migrations, so unlike the usual workflow, do not commit to main: work on a new branch from the latest origin/main, keep commits small with one-line messages, and open a pull request.
- Database changes go in a new file in supabase/migrations/. Do not apply migrations to the production database; the owner applies them. Code must keep working, with a clear "setup required" message, until a migration is applied (follow the pattern in src/app/api/cms/documents/[id]/publish/route.ts).
- Never set publication_state = 'published' directly; publishing goes through cms_publish_document.
- metadata merges at the top level only: send nested objects (rating, seo, media) complete.
- The demo provider (src/lib/editorial/demo-data.ts and the demo side of src/lib/editorial/data.ts) must mirror any new server rule.
- Data files in public/wa (ratings.json, stories.json, ...) are generated; never hand-edit them or restore an old copy.
- Run npm run typecheck, npm run lint and npm test before opening the pull request, and add tests for new SQL functions (PGlite tests in src/lib/cms/__tests__) and new routes.
- In the pull request description, list what changed, any migration the owner must apply, and how an editor checks it in /cms.

Do:
1. Self-service password reset on /login (src/app/login/page.tsx currently says to contact the administrator), using Supabase Auth's reset email, with the redirect URL documented in docs/cms-development.md. Never reveal whether an email has an account.
2. A short editor guide in docs/ (and linked from the CMS help or command palette): write and publish a story, enter and publish a review, set up a new issue and publish its reviews in bulk, upload and crop images, schedule, pin to the home page, find who changed something (History).

Done when: an editor can reset their own password, and the guide covers each task an editor does weekly.
```

---

## WA: not for Cursor

- Decide whether the Reservebar store (store.whiskyadvocate.com) should read review data from the new platform; editors reported wrong scores and links there.
- Agree with the editors on one shared list for reporting and tracking fixes, instead of email.
- Apply each step's migrations to production after review.
