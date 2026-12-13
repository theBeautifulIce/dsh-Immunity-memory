# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [0.6.3] – 2026-12-13

- Keep ordinary memory tools out of Orchestra worker sessions on the DSH 0.3 host tool registry. Preserve the 0.2 registration path and ordinary sibling conversations.
- Let a delegated role search verified facts in the original project with multiple space-separated terms. Match every term on the same fact and recheck evidence and authorization before returning it.
- Clarify the parameters used to save ordinary memories and structured records.

## [0.6.2] – 2026-12-13

- Use the signed-in desktop identity supplied by DSH 0.3.0-rc.1 for the memory panel. Keep DSH 0.2.2-rc.5 support and reject expired or non-owner sessions.
- Read the current turn from the host agent service when available. A completed turn stays closed, even with a stale projection. No database migration is required.

## [0.6.1] – 2026-12-12

- Install a release directly in DSH with its .tgz URL or file path. The directory ZIP remains available.
- Check for GitHub releases in Memory settings. Automatic checks are off by default. Scheduled updates support cancellation and wait for Desktop to exit.
- Verify the release and installed files. Back up the previous package and active library. Coordinate with the Orchestra installer on shared profiles.
- Keep the notes listing usable when the host has withheld the tool for reading full entries.

## [0.6.0] – 2026-12-06

- Fixed Orchestra roles can read verified project facts from the originating profile. Every lookup checks the live attempt and the current source evidence.
- SQLite and the companion service look up only eligible project records and recheck the selected IDs. Independent reads preserve the writer's revision.
- Notebook visibility settings remain available in the panel and ordinary memory tools.

## [0.5.0] – 2026-12-02

- Open an Endfield-style memory library with a live eight-layer chart, one search box for pasted IDs and keywords, and a drawer for prompt estimates and session receipts. The theme includes host-matched, light and dark appearances, keyboard navigation and reduced motion. Classic appearance is also available.
- Read the new Chinese and English guides for three tasks to try across chats, a screenshot of a running DSH panel and installation from the release ZIP.
- This release includes all changes listed below from RC1 through RC8 and the fixes since 0.4.29. Scoped recall and progressive tool discovery remain opt-in.

## [0.5.0-rc.8] – 2026-12-02

- Store embedded UTF-8 scripts in reviewed assets or fingerprint repository files at review. Resolve skill dependencies by scope, check named inputs and read full scripts in revision-checked pages across sessions.
- Recall applicable verified facts with their IDs. Rank controlled synonyms alongside literal hits. Keep applicable actions visible under tight budgets and use the same scoped prompt assembly in shadow comparisons.
- Display the actual per-session delivery state. Find and open memories from chat IDs. Restore ordinary native tool dispatch and expose persisted capture receipts.
- Keep local templates and settings by default during replacements. Show per-entry and settings differences, freeze independent previews, and recognize existing items on repeated merges. The paired tool benchmark now verifies receipts from a fresh SQLite reader.
- [Recording examples and verification](docs/reference/memory-0.5.0-rc.8-review.md)

## [0.5.0-rc.7]

- Require a preview and verified recovery point before replacing memories; select, verify, and restore a snapshot in Maintenance. JSON storage fails closed for destructive replacements.
- In scoped budget mode, prioritize critical entries, include retrievable IDs for long matches and report budget overflow. Legacy full injection remains the default.
- Add opt-in per-turn tool discovery with host admission checks. Measure native declarations separately from model usage.

## [0.5.0-rc.6]

- Return up to five visible project choices and the total when several names or keys match. An explicit project ID selects its goal and recent progress.
- Reuse per-record terms and field weights during prompt ranking. Compute query weights from the currently visible candidates for each scoring pass.
- See the [candidate verification results](docs/reference/memory-0.5.0-rc.6-review.md).

## [0.5.0-rc.5]

- Restore notebook navigation across restarts with an authenticated, profile- and storage-specific project checkpoint.
- Recheck evidence on explicit context reads and distinguish archived progress from live verification. Generate capture reminders only for admitted capabilities.
- See the [release acceptance results](docs/reference/memory-0.5.0-rc.5-review.md) for the frozen comparison against 0.4.29.

## [0.5.0-rc.4]

- Restore legacy notebook tool parameters. Add batch review with per-item audit and retry.
- Recheck host source coordinates and bind artifact evidence to a configured verifier, completed turn and file hash.

## [0.5.0-rc.3]

- Unified seven notebook categories with project ownership, original-text editing for legacy pitfalls, and structured capture of person profiles and events.
- Added a transactional SQLite migration for reviewed placement, duplicate aliases, and concise long-term pointers. The migration preserves original rows and verifies its backup.

## [0.5.0-rc.2]

- Refined scoped prompt assembly and how it presents applicable actions and reference material.
- See the [RC2 evaluation](docs/reference/memory-0.5.0-rc.2-review.md) for model decisions, routing latency and rollout status.

## [0.5.0-rc.1]

- Added project, skill, and asset views with scoped evidence, reviewed revisions, and retryable structured capture. The four legacy notebook categories remain available.
- Added legacy, shadow, and scoped routing modes. Legacy remains the default while the scoped rollout is evaluated.
- Added an offline legacy review command with backup and row verification, plus atomic snapshots across the supported storage backends.
- See the [candidate acceptance record](docs/reference/memory-0.5.0-rc.1-review.md) for completed tests and outstanding gates.

## Between 0.4.29 and 0.5.0-rc.1

Governed memory writes from Orchestra now persist their receipts and recovery fences.

Manual links had exactly one lookup path: the `memories` table. But a store keeps three kinds
of notebooks, and they live in three different tables — memory rows and pitfall notes in
`memories`, daily notes in `events`, asset notes in `assets`. Linking a daily note to
anything was therefore impossible: the guard asked `memories`, the daily note was not there,
and the request came back as "条目不存在" for a note that had just been read successfully.
Both storage paths (the Go service and the Node fallback) now check all three tables, so a
daily or asset note can be linked like any other entry.

Ids are also harder to get wrong now. An id ends with an eight-character random segment,
and that segment was often copied out of a note's prose instead of the id field, losing the
leading `m` — which failed with the same message as a genuinely missing entry. Lookups fall
back to the random segment, then to a case-insensitive match, then to a unique prefix, each
only when it matches exactly one entry and never guessing between several. When a copied id
still misses, the error text points at `memory_search` / `memory_notes` instead of leaving
the caller stuck; and a reference that cannot be resolved is now reported as `droppedRefs`
instead of being dropped in silence.

## [0.4.29] - 2026-11-10

The notebook index had become the second-biggest thing in the prompt. It listed every note
title and id, in order, at the tail of the system prompt — 66 entries and nearly 4,000
characters on a store that was not even large yet. The notes themselves stayed local, but
their *labels* were resident: every turn paid for a table of contents nobody read, and the
one note that actually mattered was buried in the middle of it.

The index is now a directory of categories instead of a list of titles. The prompt carries
one line per notebook — how many entries it holds — and nothing else. That is enough for
the model to know a notebook exists and roughly how much is in it, and small enough to
ignore.

Getting from "there are 42 pitfall notes" to the actual text is now a two-step, on-demand
path. `memory_notes` returns the index: filter by notebook or keyword, get back ids,
titles, a one-line summary, and a `referenced` flag for the notes an index entry points
at. `memory_get(id)` then opens the one that matters. The list never enters the prompt; only
the entry the model decided to read does.

The three built-in template headers now say so: look up details with `memory_notes`, read
them with `memory_get(id)`. The panel shows the directory as a small card, and the API
gained `notes.index` for the same listing.

## [0.4.28] - 2026-11-10

A memory that keeps growing for years turns into a wall. Every learning and to-do entry
pushed its whole body into the prompt, every turn, until the one useful line was buried
under the paragraph it came with — and the more history a store accumulated, the less of it
could be read. The fix is not to shorten memory. It is to stop loading everything by
default and let the detail stay where it belongs.

Learning entries (L4) and to-dos (L5) can now be *index entries*: one line of summary in
memory, the detail in a notebook entry, the two linked. The digest renders the summary and
a pointer — `详见：「标题」（id）` — and the notebook index marks the linked entry with ★,
so what gets opened, and when, is a decision made at the moment of use rather than a
decision made once when the memory was written.

The layer name changed with it. L5 was 「目标记忆」/Goals, which promised goals while the
layer actually holds to-dos and plans in progress; it is now 「待办事项」/Todos, in the
settings, the UI, the tool descriptions and the docs.

Two fields were added to every entry. `refs` holds the ids of the notebook entries an
index entry points at; they are validated on write — only ids that exist and are notes
survive, duplicates are dropped, an entry cannot point at itself, and at most twelve are
kept. `indexMode` is the boolean that says "render me as an index". Both persist through
the JSON archive, SQLite and the Go service, and both appear in the audit diff. The editor
gained an index switch and a notebook picker, so the link is made where the entry is
written instead of by hand-copying ids.

## [0.4.27] - 2026-11-09

The pitfall page looked half-empty: cards listed their titles, layers and ids, but the
"Symptom" and "Solution" lines stayed blank, and the tab counted 26 while the page said
"20 records". Nothing was lost — every body was still in the store.

Two small mistakes added up. The reader only understands the four canonical sections
(`## 现象`, `## 根因`, `## 解决办法`, `## 预防`); a note written as prose, or with headings
like "症状 / 判定 / 修法", parses to empty strings. Those empty strings then fell through
as `??` — which only catches `null`/`undefined`, not `''` — so the body fallback never
ran. The list also asked for `limit: 20` with no paging, so the six oldest pitfalls never
reached the page at all.

The fallback is now a real fallback: when the parsed section is empty the card shows the
beginning of the note body, and the list asks for 200 rows (the host still caps a single
page at 50). `memory_pitfall` renders the same way, so an agent reading a pitfall sees the
same text a person does.

## [0.4.26] - 2026-11-09

Long-term memory is meant to be in the prompt whole, at every turn. The digest used to rank entries and spend a character budget on them, cut each body to a few thousand characters, and — the worst part — truncate every template layer entry at 800 characters, so a long identity or language block reached the model cut mid-sentence while the UI still reported "not truncated". Injection now has a `prompt.fullInject` mode, on by default: every enabled entry goes in verbatim, no relevance cut, no per-entry cut, no budget. `topN`/`maxChars` stay as the budgeted fallback for anyone who turns it off. A 100000-character hard cap remains only so a single pathological body (up to 200000 characters is storable) cannot blow up the session, and it sets `truncated` when it fires.

Template layers are no longer treated as a reason to suppress database entries of the same layer, and the update removes that masking branch; templates are a persona base, the store is still injected. The old 30-entry / 8000-character template budget no longer caps anything in the default mode.

The audit subagent used to answer one question — whether the user's own wording supported the write — and treated missing wording as the main reason to reject. It had no way to say "supported, but not worth keeping", so one-off status updates and restatements of the current turn passed whenever a quote existed. The judge now weighs two independent dimensions: evidence, and whether the entry earns a place in long-term memory. Appearing in a quote is necessary, not sufficient; noise is rejected even when it is true. On updates the prompt also carries the previous title and body, so "edited well" and "edited away the useful part" stop looking identical.

Separately, the review card showed only the quoted user turn, so approving meant trusting a memory you could not see. Each candidate now renders the pending title, body, layer, importance, TTL, tags and notebook, plus the previous version on updates. The recent-runs list shows the written body, and the deny message carries both the new and the old text.

Workspace-scoped entries were also being dropped from sessions that asked for no particular workspace: the filter compared `null` against a scoped entry's project and excluded it, so a session with no stated project silently lost memories written from a project. The filter now only applies when a workspace is actually named; an unscoped digest carries the whole store.

## [0.4.25] - 2026-11-08

Every hourly and daily review costs tokens, and until now nothing measured whether those tokens
bought anything. A review that keeps saving nothing still ran on schedule forever.

Each review run now records the estimated tokens of the reminder block it was acting on and how many
entries it created; the capture card shows "cost per 100 tokens". The estimate is the plugin's own
conservative count of the text it writes into the prompt — the real bill stays with the host.

On top of that number sits adaptive throttling, on by default: three reviews in a row that save
nothing stretch the review interval up to 3x (hourly reviews wait up to 3x longer, daily reviews skip
forward by whole days); any saved entry lowers the multiplier by half a step, back to 1x. Immediate
signals are untouched.

## [0.4.24] - 2026-11-08

`archiveAfterDays` was one number for everything: six months is right for a project conclusion and
wrong for yesterday's short-lived fact. Retention now has a policy per layer (L2/L4/L5/L6/L7) and per
notebook (memory/daily/asset/pitfall), each a number of days — the last item of the v0.5 roadmap.

A new `retention` maintenance task archives an entry when it is still active, not pinned, and has not
been updated for the number of days its policy gives. `0` means unset, which is the default, so an
existing install behaves exactly as before until someone fills a number in. Items are only archived,
never deleted: they stay in the panel behind the status filter and in exports. The report says how
many went per layer and per notebook. The task joins the default maintenance rotation, where it is a
no-op until a policy exists.

## [0.4.23] - 2026-11-08

The diagnostics bundle listed 7 backups but its `latest` block came back as `{}`. `verifyBackup` is
async, and the bundle assembled the field without awaiting it: JSON serialization turned the pending
promise into an empty object. Only the "there is a backup" path was affected — the JSON-store path
returned `null` and looked fine.

The bundle now awaits the verification, and a test mounts a second API with a fake engine whose
`verifyBackup` is async, so a missing `await` fails the suite instead of shipping. The same test
also checks that credential-looking settings are redacted.

## [0.4.22] - 2026-11-08

`plugin.log` was a text file: fine to read, useless to filter. When something goes wrong the first
question is "which level, which event, how often", and text lines force you to scan them one by one.

Every line the plugin logs now also lands in `logs/memory-YYYY-MM-DD.jsonl` as
`{"ts","level","event","text"}`; debug steps use `event: "step"` so they can be told apart from the
normal lifecycle lines. One file caps at 2 MB and rolls into `memory-YYYY-MM-DD.1.jsonl`; only the
newest 8 files are kept. Logging never blocks the plugin: if the directory cannot be created or the
disk is full, the write just fails quietly. `plugin.log` and `boot.log` stay as they were.

The diagnostics bundle now reports the log directory, how many files it holds and the size of the
newest one, so a bug report carries the answer to "where do I look".

### Added

- Structured JSON logs under `<storageDir>/logs`, one file per day, 2 MB rotation, newest 8 kept.
- `diagnostics.bundle` includes a log summary (directory, file count, newest file size).

## [0.4.21] - 2026-11-08

When something looks wrong, the useful question is "what state is the plugin actually in?" — and
answering it from a chat window meant asking for status, settings, backup health and recent audit
one at a time. The diagnostics bundle answers it in one file.

`diagnostics.bundle` returns the moment it was generated, the runtime, the full status, the settings
with credential-looking fields redacted, how many backups exist plus the verification result of the
newest one, the last 20 audit entries and usage totals. The panel's「导出诊断包」button downloads it
as `dsh-memory-diagnostics-<timestamp>.json`. It is read-only: nothing is written and no backup is
touched.

### Added

- `diagnostics.bundle` plus a「导出诊断包」panel button: status, redacted settings, backup
  verification, recent audit and usage in a single downloadable JSON file.

## [0.4.20] - 2026-11-08

A backup that exists is not a backup that works. `backups.list` could only tell you the file was
there, and the repair path silently trusted it — a truncated or half-synced file would have been
"restored" over a healthy database.

Backups can now be verified: the file is copied into a temporary directory, opened there, checked
with `PRAGMA integrity_check`, and the entries and relations are counted. The temporary copy keeps
verification away from the live database (and from whatever `-wal` the store still holds). Panel
gains a「校验最新备份」button, the API gains `backups.verify`, and `node scripts/verify-backup.mjs
[--all]` does the same from a terminal and exits non-zero when a backup fails.

### Added

- `backups.verify` and a panel button: restore the newest backup into a temporary store, count what
  is inside and run integrity before trusting it.
- `node scripts/verify-backup.mjs [--all] [backups 目录]`: same check from a terminal, non-zero exit
  when any backup fails.

## [0.4.19] - 2026-11-08

Related entries showed the same neighbour twice. Two separate causes, both from writing links
from each side's point of view: the automatic builder inserted a row for `A→B` and another for
`B→A`, and a pair that had been judged by hand kept its `related` row next to the `manual` one.
On a 19-pair store that meant 38 rows, and the panel listed each neighbour twice.

Automatic edges are now merged into one canonical row per pair (lower id first, weight = the
larger of the two directions, so a relation seen from only one side is not dropped), in both the
Go service and the SQLite store. The link list additionally folds `manual` and `related` rows for
the same neighbour into one entry, preferring `manual` because that is a judgement and taking the
higher weight. Graph lookups are unaffected: they already match on either column.

### Fixed

- Automatic related edges are stored once per pair instead of once per direction.
- `links.list` / `memory_link` no longer lists a neighbour twice when a manual link and an
  automatic relation describe the same pair.

## [0.4.18] - 2026-11-08

Related entries in the panel showed memory ids instead of titles. The link list only ever
carried the other end's id; the panel resolved titles from the entries on the current page,
so anything outside that page fell back to `mem_…` — readable for a machine, useless for a
person deciding whether the link is right.

The list now resolves the other end against the whole store and returns its title, layer and
kind alongside the edge, so the panel shows `L4 · 灯箱验收卡在物业` instead of an id even when
that entry lives on another page. Ids still travel as the key, unchanged, so the API shape
only gained fields.

### Fixed

- `links.list` / `memory_link` list results carry the other entry's title, layer and type,
  not just its id.

## [0.4.17] - 2026-11-08

The injection line cap was quietly doing the damage. `prompt.topN` was clamped to 30 in
settings, so asking the bench for 45 lines changed nothing and the earlier "the 6000-character
budget is the limit" reading was wrong — it was a clamp, not a budget. Measuring a missed
question directly settled it: 30 lines used 3,323 characters, 45 lines used 4,854, both well
inside the character cap, and the answer that had been missing appeared at line 45.

Raising the allowed cap to 60 lifts how many answers get into the injected context without
touching the top ranks on the 714-question set:

| lines | @1 | @3 | @10 | in context | missed |
| --- | --- | --- | --- | --- | --- |
| 30 | 446 (62.5%) | 597 (83.6%) | 647 (90.6%) | 672 (94.1%) | 42 |
| 45 | 446 (62.5%) | 597 (83.6%) | 647 (90.6%) | 690 (96.6%) | 24 |
| 60 | 446 (62.5%) | 597 (83.6%) | 647 (90.6%) | 697 (97.6%) | 17 |

Defaults stay at the template budgets (6-10 lines); this only lifts the ceiling for people
and runs that deliberately override it. The remaining 17 are the paraphrase cases lexical
ranking cannot reach — 15 of them share no rare word with the question at all.

### Changed

- `prompt.topN` and custom-template `topN` accept up to 60 instead of 30, in settings and
  in the template editor.

## [0.4.16] - 2026-11-08

Manual links only existed in the panel and in `memory_link`: prompt injection still
walked a word-overlap graph built per request, so a link the user or the agent judged
right had no effect on what the model actually saw. The engine now keeps a manual-link
adjacency in memory — read once at load, updated as links are created or removed — and
injection walks both kinds of edges with the same seed/bonus rule. The edge weight a
person sets is the edge weight the ranker uses.

Also measured, and deliberately not shipped: boosting entries that cover several rare
query words. It looked like the obvious fix for the 27 questions whose evidence shares a
rare word and still missed, but on the 714-question set it cost 7-8 answers at @1/@3 and
pushed the unranked count from 42 to 56 at both 0.35 and 0.7 strength. The shared rare
word is usually a coincidence (the same noun appears in several turns), so rewarding it
further just crowds out the right answer.

### Added

- Prompt injection follows manual links: an entry linked to a hit is pulled in and ranked
  by the link weight, even with no shared wording.
- `scripts/bench-missing.mjs` attributes every unranked question to one of two reasons:
  no rare shared word (paraphrase, out of reach for lexical ranking) or a rare shared
  word that still ranked below the budget. On the current set: 15 paraphrase, 27 ranked
  out.

## [0.4.15] - 2026-11-08

A manual link was written to the audit log but stayed invisible in `memory_diff`: the
entry carried no change snapshot, so the diff filter dropped it. Links can now be audited
from the same place as every other change — `memory_diff` returns them as `link` /
`unlink` operations, with the initiating entry as the item id, the other end in `reason`,
and both titles in the summary. The plain audit action stays as well, so the log view
keeps its human-readable line.

### Fixed

- Manual link and unlink events now appear in `memory_diff` with an actor and both ends.

## [0.4.14] - 2026-11-08

0.4.13 let a person link two entries from the panel. The agent could read those links
but not make them, so any link it noticed as obviously right had to wait for a human.
`memory_link` closes that: `action=list` shows the links of one entry with the other
side's title, `action=link` connects two entries the agent has judged to be the same
thread, `action=unlink` drops a link it judged wrong. Writes go through the same engine
calls as the panel (`linkItems` / `unlinkItems`), are recorded in the audit log with the
agent as actor, and land on the `manual` edge type so the automatic rebuild never wipes
them. On a store without link support the tool lists nothing and refuses writes with an
explicit message instead of failing quietly.

### Added

- `memory_link` tool (list / link / unlink) for manual relationship edges.
- README tool table updated to twelve tools.

## [0.4.13] - 2026-11-08

Automatic links only know about literal overlap, so two entries that are clearly the
same thread in different words stay unconnected, and a wrong automatic edge had no
place to be corrected. Manual links close that gap: they live under their own
`manual` edge type, so the automatic rebuild (`DELETE ... WHERE edge_type='related'`)
never wipes them, and both storage backends expose the same three calls — `links.list`,
`links.upsert`, `links.delete` in the Go service, and `links`/`linkItems`/`unlinkItems`
on the Node SQLite store. The entry editor now has a “关联条目 / Related entries” block
that lists the current links with their weight, searches other entries by title or
question, and lets the user link or unlink them; it is hidden while creating a new
entry. Manual links are written to the audit log and survive automatic rebuilds.

### Added

- Manual relationship edges (`manual`) with list/create/delete on both the Go service
  (`/links/list`, `/links/upsert`, `/links/delete`) and the Node SQLite store.
- “关联条目 / Related entries” block in the entry editor: list links, search entries,
  link, unlink.

### Changed

- `ItemEditor` receives `api`, `items` and `notify` so the relations block can resolve
  the other end's title within the current page of results.

### Notes

- Edges are stored once, with ids normalised in lexicographic order; a repeated link in
  the opposite direction updates the existing row instead of creating a second one.
- Existing installations must be restarted (plugin reload) for the new API methods to
  be registered.

## [0.4.12] - 2026-11-08

0.4.11 shipped the relationship graph in the Node SQLite layer, but the running
installation is served by the Go service, so the live store still had zero `related`
edges after a restart. The graph is now built on the side that actually owns the
database: `go-service/internal/store/related.go` derives the same idf-weighted cosine
neighbours (top 3 per item, threshold 0.22) and rebuilds them on open, after
`UpsertItems` and after `DeleteItems`.

Rebuilding them on open exposed a second, older bug: the Go `upsertItem` reassembled
`metadata` from a fixed field list that never included `questions`, and a service
restart makes the JS side treat every item as new, so one restart wiped the
"能回答什么问题" entries for all 40 memories. `Item` now carries `Questions`, the write
path keeps the stored values when the incoming item has none (the same protection the
Node store got in 0.4.10), and `loadMemories` parses them back so the engine sees them.
The lost entries were restored from the pre-dedupe backup with
`scripts/backfill-questions.mjs`.

### Added

- `go-service/internal/store/related.go`: `SyncRelatedEdges()` — rebuilds `related`
  edges from live items, pruning stale ones in the same transaction.
- `tests/go-service.test.mjs`: related edges are created on write, and `questions`
  survive a rewrite that does not carry them.

### Fixed

- Go service dropped `metadata.questions` on every upsert, and a service restart
  rewrote the whole table, erasing the questions for every memory.
- The "delete clears indexes" test assumed a fixed item count and broke as soon as
  another test added items; it now compares before/after.

## [0.4.11] - 2026-11-08

The relationship graph existed in code and in the settings, but it had no edges to walk:
the store only ever wrote `conflict` edges, and the injection path never consulted the
graph at all. Now every write also derives `related` edges between items whose tokens
overlap by cosine ≥ `RELATED_EDGE_MIN` (top 3 neighbours each, rebuilt wholesale);
`graphMinWeight` defaults to 0.22 instead of 0.5 so those real cosines are not filtered
out, and `buildDigest()` adds a small neighbour bonus: when one of the top
seeds is highly relevant, the items connected to it get pulled up even if they share no
query token with the question. On the live store (39 items) the threshold makes a real
difference: 0.28 leaves 22 items isolated and the largest cluster at 3, 0.22 leaves 7
isolated with a 6-item cluster, 0.18 connects almost everything into one blob.

Measured on the 714-question benchmark (30-item budget): the bonus is worth +8 on
recall@3 at weight 0.3 (605 vs 597) but costs −6 on recall@1 (442 vs 448); at 0.12 it
costs nothing and moves recall@10 645 → 647. It is a word-overlap graph, so it only
recovers answers to questions that were discussed "with the same words but not the
question's words"; the 42 remaining misses are paraphrases and cross-turn stitching,
which no lexical edge can reach. Default is therefore 0.12, and injecting remains
switchable via `retrieval.graph`.

### Added

- `engine.js`: `graphEdgeIndex()` / `applyGraphBonus()` — in-memory idf-weighted cosine
  graph over the injection candidates, top 3 neighbours per item, seeds = top 8 by score,
  bonus = `seed.score * edgeWeight * GRAPH_BONUS`.
- `sqlite.js`: `syncRelatedEdges()` — writes `related` edges (`RELATED_EDGE_MIN` 0.22,
  top 3 per item) on every save, capped at 800 items; clears stale edges when fewer than
  two items remain.

### Changed

- `settings.js`: `retrieval.graphMinWeight` default 0.5 → 0.22 (the old 0.5 default is
  migrated; values a user typed are left alone).
- `buildDigest()`: graph bonus runs between PRF expansion and hit-bar selection, gated by
  `DSH_GRAPH` and `retrieval.graph`.

### Known limitation

- Edges are built from tokens, not meaning: paraphrase and anaphora still produce no edge.
  `memory_search` and injection each build their own graph today (the former from the
  stored table, the latter in memory per query).

## [0.4.10] - 2026-11-08

A live store lost nine items' `questions` field after they had been backfilled straight
into SQLite: the running plugin still held the pre-backfill copy in memory, and any
ordinary write (an access-count bump, a maintenance pass) rewrote `metadata` wholesale,
so an empty `questions` array silently erased the good one. The store now reads the
stored questions before overwriting an empty array, and the incremental-write signature
includes `questions` and `tags` so a change to either is actually persisted instead of
waiting for some other field to move with it.

### Fixed

- `upsertItem()`: when an item arrives with no `questions`, keep the ones already in the
  row (`readStoredQuestions()`), instead of replacing `metadata` and losing them.
- `itemSignature()`: include `questions` and `tags`; previously a write that only touched
  either of them was skipped as "unchanged".

### Known limitation

- Clearing all questions through `memory_update` is now refused by the same guard; the
  old value survives. Edit the database directly when a memory must have none.

## [0.4.9] - 2026-11-08

The retrieval weights were tuned for a chat log, not for a memory store: recency held
0.15 while relevance held 0.55, so a fact from three months ago lost to an unrelated
sentence from yesterday. On the 714-question benchmark this single line was the
largest loss we had left. Relevance now holds 0.75, importance 0.12, recency 0.03 and
access 0.1: recall@1 54.3% → 62.7%, recall@10 79.3% → 90.3%, in-list 89.1% → 94.1%
(42 questions now miss the list entirely, down from 78). Recency still breaks ties
(equal scores prefer the newer item) and expiry/forgetting are untouched; what changed
is that a stale-but-relevant fact no longer loses to a recent-but-irrelevant one.

### Changed

- `scoreItem()`: `base = (relevance * 0.75 + importance * 0.12 + recency * 0.03 +
  access * 0.1) * weight` (was `0.55 / 0.2 / 0.15 / 0.1`).

### Not changed (measured, rejected)

- Query coverage weighting (`matched / answerable` blended into `queryRelevance()`):
  0.3 → recall@1 51.5%, 0.12 → 53.4%, both below the 54.3% baseline. BM25's idf already
  carries that signal; multiplying by coverage leans back toward long items that happen
  to share several common words.

## [0.4.8] - 2026-11-08

Tags were ranking topic words, not the way he actually asks. This release adds an
explicit `questions` field — one to four sentences written in the asker's voice —
that carries the same weight as the title during recall. The A/B is honest: the
questions were written from the source turns only, never from the exam text, and on
61 single-anchor questions that share those turns recall@1 went 49.2% → 57.4%
(15 better, 1 worse). Entries without questions behave exactly as before.

### Added

- `questions` on memories and notebook entries (`MAX_QUESTIONS = 4`,
  `MAX_QUESTION_LENGTH = 120`, `normalizeQuestions()`): whitespace collapsed,
  lower-cased de-duplication, truncated. Stored inside the `metadata` JSON column, so
  no schema migration and existing rows keep working.
- Retrieval: `queryRelevance()` folds title and questions into one `strongTokens` set
  (2× weight, each token counted once) and `matchedQueryTokens()` sponges
  `searchableText(item)`, so a question's wording also counts as hit evidence.
  Questions are index-only — they never enter the injected body or the token budget.
- Capture prompt now asks for one 「能回答什么问题」 sentence per item, written from the
  original wording, explicitly not reverse-engineered from the answer.
- Surface: `memory_write` / `memory_update` / `memory_capture` accept it, the panel
  editor has a 「能回答什么问题 / Questions it answers」 box (`/`-separated), diff labels
  and `memory_get` show it.
- `scripts/questions-ab.mjs`: samples single-anchor turns (source text only, the exam
  question is never printed), then A/Bs the same exams with and without the authored
  questions.

### Changed

- `tests/recall.test.mjs` is 12 items (was 10): a question phrased differently from the
  body still ranks first and is labelled `·命中`, and questions are capped and
  de-duplicated on write and replace wholesale on update.
- Full `scripts/check.mjs` green: 40 modules, 61 engine + 12 audit + 15 tools +
  10 search + 12 recall + 13 sqlite + 6 native + 12 go-service + 8 engine×go,
  21 panel renders.
- `scripts/bench-retrieval.mjs` holds at 54.3% @1 — benchmark items carry no
  questions, so this round should not move that number, and it did not.

## [0.4.7] - 2026-11-08

Smaller, sharper digest after 0.4.6's ranking work. This round is honest about what
did *not* help: making injection cheaper and more readable moved the needle for the
model reading it, while two further ranking ideas were measured and dropped because
they landed inside the noise band on the 714-question benchmark (54.3% vs 54.5% @1
is one question either way).

### Added

- Query-side synonym expansion (`QUERY_EXPANSIONS`, 21 entries, `expandQueryTokens()`):
  asking 「多大」 now also looks for 「年龄」「岁」「出生」「生日」, 「在哪」 for
  「地点」「地址」. Expansion only adds tokens to the query, never to stored items, so
  it cannot corrupt what is remembered. Measured neutral on the synthetic benchmark
  (whose dialogues reuse the same wording) and kept for real conversation.
- Layered digest rendering: a hit entry gets up to 400 characters of body, the top
  three get 260, everything else is cut to 90 (`HIT_BODY_CHARS` / `TOP_BODY_CHARS` /
  `BACKGROUND_BODY_CHARS`). Same token budget, far more of it spent on the entries
  that matter this turn.

### Changed

- `tests/recall.test.mjs` grew to 10 checks: synonym expansion reaching an item that
  only says the birth year, and the hit entry getting a longer body than background
  entries.

### Not changed (measured, rejected)

- Answer-shape matching (prefer items containing a date/number/name when the question
  asks when/how much/who): recall@1 53.8% vs 54.3%, reverted.
- Same-day neighbour boosting: recall@1 54.2%, recall@10 +0.1pt, reverted as noise.

## [0.4.6] - 2026-11-08

Ranking quality, measured on a public 714-question benchmark: recall@1 went from
44.0% to 54.5%, recall@3 from 59.0% to 70.2%, recall@10 from 72.7% to 78.9%, and
"not even in the digest" dropped from 13.7% to 10.5% of questions. No embeddings,
no model calls — all of it is lexical scoring.

### Changed

- `queryRelevance()` is now BM25 instead of plain hit-counting: rare query terms
  weigh more (idf), long items are penalised (length normalisation), and repeated
  occurrences saturate. Scores are still normalised to 0-1, so `RELEVANCE_HIT`
  keeps its meaning.
- Per-corpus statistics are computed once per turn (`corpusStats()`: item count,
  average length, document frequency) and shared by every candidate.
- Query terms are filtered against a small stop-word list (`QUERY_STOP_TOKENS`) —
  Chinese is tokenised into characters plus bigrams, so 「的」「我」「一下」「然后」
  used to carry as much weight as 「灯塔」.
- Only terms appearing in at most 35% of candidates (`QUERY_DF_RATIO`) take part
  in scoring.
- Pseudo-relevance feedback: after the first pass the rare terms of the best
  candidate are added back to the query (`PRF_WEIGHT` 0.45, up to 5 terms) and
  everyone is rescored. The `·命中` badge still uses the original query only, so
  feedback cannot blur which line is actually the best match.
- Equal scores now break towards the newer item instead of insertion order: when
  the same topic was recorded twice, the later version is the current one.

### Added

- `scripts/bench-retrieval.mjs`: adapter for the public
  [chat-memory-benchmark](https://github.com/Ornn8/chat-memory-benchmark) (MIT).
  It feeds each persona's history into a sandbox store up to the question's
  cutoff turn and reports retrieval `@1/@3/@10`, whether the evidence turn made
  the digest at all, badge precision, and a per-topic breakdown. `BENCH_DIR`
  points at the clone, `BENCH_LIMIT` samples, `BENCH_MERGE` changes how many
  turns go into one item. Full run takes about 20 seconds and never touches the
  live store.

### Tests

- `tests/recall.test.mjs` grew to 8 cases: a query mixing a ubiquitous term
  (「用户」) with a rare one (「柠檬酸」) must rank the rare-term item first.
- `scripts/check.mjs` now runs `tests/recall.test.mjs` as well — it had been
  added to the repo but never wired into the default check.

## [0.4.5] - 2026-11-08

Tighten the `·命中` badge so it means something: only the item that is clearly
the best match of the turn gets it, and unrelated questions no longer light up
half the digest.

### Fixed

- The hit badge no longer fires on background noise. A single common word
  (「一下」「这段」) used to be enough to reach the old 0.12 threshold; a line is
  now marked only when its relevance is the strict maximum of the turn, is at
  least 1.5× the next distinct score, and matches at least two query tokens.
- Ties are treated as "cannot tell them apart" and mark nothing, instead of
  marking every tied line.
- `injectionStats()` lines now carry `matched` (how many query tokens the item
  hit) alongside `relevance`, and `query.hitBar` reports the effective threshold
  (`null` when this turn marks nothing). The field had been dropped when the
  stats objects were rebuilt.

### Tests

- `tests/recall.test.mjs` grew to 7 cases: an unrelated question
  (「今天上海天气怎么样」) and a single-token question must both leave the digest
  unmarked, and a real hit must cover at least two query tokens.
- `scripts/recall-eval.mjs`: sandbox evaluation harness — 21 seeded memories,
  20 recall questions plus 3 negatives, reporting `@1/@3/@5` and badge accuracy.
  Current numbers: `@1` 18/20, `@3` 20/20, `@5` 20/20, 13/20 badged, 0 false
  badges across the 3 negatives.

## [0.4.4] - 2026-11-08

Recall reranking: the injected digest now follows what the current turn is
about, instead of always replaying the highest-importance items.

### Added

- Per-turn context for ranking: the last eight user messages and failed tool
  results (700 characters each, 30-minute TTL, memory only — never persisted,
  never exported) are recorded via `engine.noteTurnContext()` and reset when the
  session changes.
- `promptDigest()` / `injectionStats()` now report `query` (`used`, `tokens`,
  `chars`, `preview`), and every injected line carries `relevance`. Lines above
  the hit threshold are labelled `·命中`, so "relevant to this turn" is visually
  distinct from "background".
- `engine.turnContext()` exposes what the ranking currently sees.

### Changed

- Query tokens are filtered by document frequency before scoring: tokens no
  memory mentions, and tokens more than half of the memories mention, are
  dropped, and at most 32 remain. A long turn therefore keeps its discriminating
  words instead of diluting relevance to zero.
- `scoreItem()` delegates the lexical half to `queryRelevance()`; the ranking
  weights are unchanged (`relevance 0.55 / importance 0.2 / recency 0.15 /
  access 0.1`, × status weight, × forgetting factor, + pin boost), so with no
  turn context the order is exactly what it was before.
- Injection is skipped back to importance-only ranking above 4000 candidate
  items, so a very large library cannot turn every request into a full scan.

### Tests

- New `tests/recall.test.mjs` (5 cases): importance-only order without context,
  a tool error pulling the matching memory to the front with a hit marker,
  duplicate suppression, session switch reset, and blank input ignored.

## [0.4.3] - 2026-11-08

Audit transparency, human-source detection, and a clearer split between what
the agent may touch and what only the user may touch.

### Fixed

- Audit denials for `memory_write` / `memory_update` now carry the pending
  payload into the approval dialog: tool, action, target id, layer, importance,
  TTL, tags, title, body, and quote. Previously the dialog showed only the
  judge's comment, so approving meant approving text the user could not see.
  The body is capped at 1200 characters and the whole reason at 2000.
- The pending snapshot is built before `recordAuditRun`, so a store failure can
  no longer produce a denial with no content.
- `sourceQuote()` no longer discards user messages delivered by a channel
  plugin: a `source.kind` of `plugin:<id>` (for example `plugin:dsh-onebot` for
  QQ) now counts as the user's own words, and a missing or non-object source
  falls back to `data.message.role` / `data.role`. When no quote can be found it
  logs a warning with up to five source samples instead of staying silent.
- Immutable layers (L0 / L1 / L3) are read-only to the agent only. The user can
  edit and delete them in the panel without enabling anything;
  `assertLayerWritable(active, layer, actor)` defaults to `'agent'`, and the
  delete / update guards check `actor !== 'user'`. The settings switch is now
  labelled "also let the agent edit immutable layers".
- Approving or rejecting a consolidation candidate no longer fails with
  `NOT_CANDIDATE` when the list legitimately shows states the guard did not
  expect (`new`, `rejected`): the check now asks
  `consolidationCandidates()` whether the entry is actually listed.

### Added

- `items.list` returns `content`, and the consolidation panel renders the
  candidate body plus a state chip (not proposed / pending audit / rejected
  before / consolidated) with per-row busy labels.
- The notebook filter gained an "all notes" option (empty id); new items still
  default to the `memory` notebook, which is now named "fragment notes" with a
  one-line hint (who / where / what it is called / how much).

### Tests

- `tests/client.render.mjs` asserts the client never calls `window.prompt(`,
  because some DSH desktop builds do not implement it and the click silently
  does nothing.

## [0.4.2] - 2026-11-06

### Fixed

- Approving or rejecting an audit candidate no longer depends on
  `window.prompt`. Some DSH desktop/webview builds do not support it, so the
  button could fail before entering the busy state or sending `audit.decide`.
  Audit notes are optional and an empty note is now submitted directly.

## [0.4.1] - 2026-11-06

UI and documentation polish for automatic memory capture.

### Changed

- Change cards now mark the operation with a small colored dot inside the
  operation badge instead of a thick colored left border.
- Reworded the automatic-capture responsibility boundary: the plugin detects,
  queues, and deduplicates; the agent decides fact, layer, and TTL. The audit gate
  still covers the two explicit `memory_write` / `memory_update` entry points.

## [0.4.0] - 2026-11-06

Automatic-memory capture release: signal detection, hourly/daily review queues,
and a dedicated capture tool, while the agent remains responsible for every fact,
layer, and TTL decision.

### Added

- `memory_capture` tool and capture service: the agent submits `facts` (each with
  an explicit mutable layer and `ttlDays`) and `notes` (notebook entries). Reports
  created/skipped/errors and can clear a handled reminder with `pendingId`.
- Immediate capture signals from `session/event`: user corrections, remember
  requests, clear satisfaction/dissatisfaction, and assistant self-correction.
  Signals are queued, never written directly; the system prompt shows pending
  signals and the capture rules.
- Small/large review timers: every X hours review the previous X hours, and a
  daily review at a configurable `HH:MM` with a configurable lookback. Queued
  reviews are handled by the agent like any other capture.
- `autoCapture` settings group and schema: enable/disable, immediate signals,
  hourly/daily cadence, review windows, max facts/notes, notebook dedupe threshold,
  and queue size.
- Code-level notebook deduplication: NFKC normalization plus exact/Jaccard matching
  within the same notebook; memory-layer writes still use engine semantic dedupe.
- Seeded/queued capture state is persisted under `meta.capture`, with pending
  signals, recent runs, and last review timestamps shown in diagnostics and the
  maintenance panel. `capture.stats` / `capture.tick` API methods are available.
- `memoryWriteHooks` service remains the low-level write-lifecycle extension point;
  automatic capture is intentionally separate and model-driven.

### Tests

- Engine 61, tools 15, API 24, render 21; full self-check 35 syntax modules plus
  audit 12, search 10, SQLite 13, native 6, Go service 12, engine×Go 8.

### Notes

- The plugin does not extract facts or guess layers/TTLs. If the model does not
  call `memory_capture`, nothing is written; this is deliberate.
- Triggers are heuristic and only produce reminders; token cost depends on how
  often the agent acts on them and should be measured in real use before tuning.

## [0.3.1] - 2026-11-06

Patch release exposing the write-lifecycle hook registry to other Cordis plugins.

### Added

- `ctx.provide('memoryWriteHooks', engine.writeHooks)`: sibling plugins can call
  `ctx.get('memoryWriteHooks')` and register before/after handlers without
  importing the engine. Bootstrap now reports `writeHooks.service`.

### Notes

- Registering a hook does not create or update memories automatically. Automatic
  update remains a policy that a registering plugin must implement.

## [0.3.0] - 2026-11-06

Memory-quality and observability release: conflict resolution, forgetting curve,
per-project spaces, maintenance/slow-query diagnostics, memory health score, and
generic write-lifecycle hooks.

### Added

- Conflict resolution (`conflicts.resolve`): explicitly keep one side, or merge
  title/content/tags into the winner, archive the loser with `supersededBy` /
  `validTo`, and record the decision in the audit log. The editor exposes
  “keep this entry” and “merge body” actions.
- Forgetting curve: retrieval score multiplies the base score by a configurable
  exponential decay (`retrieval.forgetting.*`, based on `lastAccessAt`), with a
  floor so old memories remain reachable. Importance itself is not silently
  rewritten.
- Per-project memory spaces: entries carry an optional normalized `workspace`;
  writes default to the current session cwd, searches default to that project
  plus global entries, and `workspace: "*"` searches everything. Same-key and
  conflict detection are scoped to one workspace.
- Observability: `diagnostics` API and maintenance card show a 0–100 health
  score with issue breakdown, recent maintenance runs, slow queries, and the
  latest injection hit rate. `maintenance.slowQueryMs` / `slowQueryKeep` and
  `maintenance.historyKeep` are configurable.
- Generic write hooks (`lib/write-hooks.js`): register before/after handlers for
  create, update, import and conflict resolution. Before hooks can rewrite input
  or block with a reason; hook errors fail open. `hooks.list` and the bootstrap
  payload expose the registry; the maintenance page shows registered hooks.

### Changed

- `memory_write` / `memory_search` accept `workspace`; `memory_get`,
  `memory_update` and `memory_forget` validate the current project scope.
- `promptDigest` records the ids it injected, so the next searches can compute a
  real injection hit rate.

### Fixed

- Slow-query logging treats `maintenance.slowQueryMs = 0` as “log every search”
  instead of silently clamping to 1 ms.
- Conflict resolution rejects cross-project or cross-layer pairs instead of
  merging unrelated entries.
- Same-key writes still renew TTL, and conflict rejection no longer archives an
  update target that was never applied.

## [0.2.0] - 2026-11-06

Write-audit hook with a pending-candidate queue, isolated-judge token accounting,
entity keys / provenance / supersedes, and a hardened audit approval path.

### Added

- Write-audit hook (`hook.*`, default off): an isolated subagent reviews every
  `memory_write` / `memory_update` against the user's turn, with enforce vs
  shadow mode, confidence threshold, timeout fail-open, candidate queue, and
  per-run input/output/cache token accounting.
- Entity keys and versioning: `memory_write` with the same `key`, layer, type,
  and notebook updates the active entry in place instead of appending a
  duplicate; `supersedes` archives old versions and hides them from prompt
  injection and default search.
- Provenance on writes: `quote` captures the user's source text and `turn`
  records where it came from; `memory_get` surfaces both.
- Audit tab in the sidebar page with hook toggle, token KPIs, pending
  candidates, approve/reject, and recent runs.

### Fixed

- Keep the long-term-memory prompt header visible when the store is empty, so a
  brand-new session still learns that `memory_write`/`memory_search` exist
  instead of seeing only the tool schemas.
- Refresh the package metadata description so it matches the shipped
  eight-layer memory, four notebooks, hybrid retrieval, templates, and UI.
- Resolve the repository root and the DSH web profile from the current
  checkout and `DSH_HOME` instead of hard-coded developer paths in the client
  render test.
- Renew the freshness period when an idempotent same-key write repeats the same
  content, and stop counting already-decided audit candidates as pending while
  including both rejected and needs-user denials in the blocked KPI.
- Keep the write-audit hook fail-open when settings or the audit ledger cannot be
  read/written, and time out `startActivation` as well as the judge result.
  Concurrent decisions are serialized, an already-persisted candidate is adopted
  after a crash instead of being written twice, long candidate content is kept
  in full through approval, and rejecting an update candidate no longer archives
  a memory that the update never touched.

## [0.1.0] - 2026-11-06

First public release of **dsh-Immunity-memory** (technical plugin id:
`dsh-memory-plugin`).

### Added

- Eight-layer memory model (L0-L7) with immutable L0/L1/L3 and mutable
  L2/L4-L7; the agent selects the mutable layer by content.
- Four notebooks: memory, daily, asset, and pitfall. Pitfall notes use the
  symptom / root cause / fix / prevention shape with record, search, and
  check operations.
- 10 agent tools: `memory_write`, `memory_search`, `memory_get`,
  `memory_update`, `memory_forget`, `memory_stats`, `memory_usage`,
  `memory_consolidate`, `memory_pitfall`, and `memory_diff`.
- Hybrid retrieval: SQLite FTS5 bm25, 384-dimensional hashed-vector cosine,
  and graph BFS, fused with configurable weights (default 0.4 / 0.4 / 0.2).
- Go memory service with SQLite persistence, FTS5, graph traversal, audit,
  backup, integrity checks, and graceful shutdown.
- Optional Rust native core for batch cosine, importance scoring, and
  similarity/dedupe; automatic JavaScript fallback when unavailable.
- Memory templates organized by L0/L1/L3 immutable entries, with hot
  switching while L2/L4-L7 shared memories remain untouched.
- Prompt injection with preview, per-layer token counts, and a usage ledger
  for query/result tokens.
- Consolidation candidates with agent or UI review; approved entries become
  permanent L1/L3 memories and lose their TTL.
- Hard TTL requirement for mutable writes and updates (`TTL_REQUIRED` when
  omitted), plus expiry cleanup and archive maintenance.
- Git-style red/green change diff in the UI, with line-level LCS and
  human-readable field formatting; `memory_diff` and the API stay lossless
  JSON.
- Sidebar "Memory" page and settings section: memories, notebooks, pitfalls,
  changes, usage, consolidation, settings, and maintenance.
- Chinese/English UI and plugin metadata.
- Versioned SQLite migrations, WAL, rotating backups, restore, export/import,
  and integrity checks.
- Self-check suite: syntax, engine, tools, retrieval, SQLite, native, Go
  service, API, and client render tests.
- Benchmark tooling and a performance report.

### Security

- Data is stored locally; no cloud memory API or extra credentials are used.
- The loopback Go service uses a random token per process.
- Backups and memory databases are treated as sensitive local data.

[Unreleased]: https://github.com/theBeautifulIce/dsh-Immunity-memory/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/tag/v0.2.0
[0.1.0]: https://github.com/theBeautifulIce/dsh-Immunity-memory/releases/tag/v0.1.0
