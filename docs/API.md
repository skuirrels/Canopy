# Canopy API contract

The optional [verified intake API](FACTORY-INTAKE.md) adds configured GitHub issue and recurring review sources, complete-coverage receipts, deduplicated candidates and explicit provenance-bound triage. It never dispatches work.

The optional [Software Factory configuration API](SOFTWARE-FACTORY.md) adds versioned pipelines and task attachments. Its configuration endpoints never dispatch work or change task workflow status.

Phase 1 is a local, single-user workspace. Authentication is deliberately deferred. Bind to loopback; do not expose it publicly.

GET /api/workspace returns all projects, work items, workflow statuses and assignee records, sourced from DuckDB. No demonstration data is inserted on startup.

Mutation responses return the authoritative workspace snapshot. Project changes require expectedRevision; stale requests return 409 without changing data. Validation returns 400 Problem Details, missing resources 404. All mutations are serialized by the sole backend process, run in a database transaction, and only return success after commit. Client cancellation never implies a successful save.

GET /api/workflow-defaults returns the configured names, colours and completion flags for future projects.
POST /api/projects: name, description, color. Creates workflow columns from the configured WorkflowDefaults.
PATCH /api/projects/{id}: expectedRevision, name, description, color.
DELETE /api/projects/{id}?expectedRevision=: deletes project and its tasks, dependencies, statuses.
POST /api/projects/{id}/items: expectedRevision, title, parentId?, statusId?, componentTitle?. Supply componentTitle only for an empty project without parentId. The parent starts in the first column. Parent and child commit together or both roll back.
PATCH /api/items/{id}: expectedRevision, title, specJson, statusId, priority (none/low/medium/high/urgent), assigneeIds[] (legacy assigneeId?), estimatedHours?, startDate?, dueDate?, dependencyIds[]. estimatedHours is an optional finite non-negative number of hours, including fractions: null clears the estimate, omission preserves it. It is independent of dates, workflow status and assignee count; editing one never calculates or changes the other. Dates are ISO dates; start must not exceed due date. Dependencies must be in the same project and cannot form a cycle. Specs are Tiptap JSON documents.
POST /api/items/{id}/move: expectedRevision, parentId?, statusId, beforeId?. Reparents and reorders an item atomically; moving a parent preserves descendants. beforeId must be a sibling in the destination status. Hierarchy cycles are rejected.
DELETE /api/items/{id}?expectedRevision=: deletes the entire subtree, removing incoming dependency links.
PUT /api/projects/{id}/layout: expectedRevision, positions[{id,x,y}]. Saves mind-map positions independently of hierarchy.
POST /api/projects/{id}/status-order: expectedRevision, statusIds[]. Must include every project column exactly once.
POST /api/projects/{id}/sibling-order: expectedRevision, parentId?, itemIds[]. Must include every immediate child of this parent exactly once, across all workflow statuses. A null parent orders root components. Missing, duplicated, foreign, or non-sibling IDs are rejected atomically. Changes only siblingPosition; task contents, parent, workflow status/order, map layout and descendants remain unchanged.
POST /api/projects/{id}/statuses: expectedRevision, name, color.
PATCH /api/statuses/{id}: expectedRevision, name, color, isCompleted.
DELETE /api/statuses/{id}?expectedRevision=: only empty columns can be removed; one column must remain.
POST /api/people: name. Creates an assignee record, not an authenticated account.
DELETE /api/people/{id}: removes an assignee record, clears assignments atomically, and increments revisions of affected projects.
GET /api/health: readiness probe.
GET /openapi/v1.json: generated OpenAPI from these implemented endpoint contracts.

Work items expose position for Kanban ordering within a parent/status, and siblingPosition for Components ordering within a parent across statuses. Both are persisted independently of map layout. Completion is explicitly configured on a column. Parent progress is calculated from descendant completion, never from fixed example values. IDs are client-opaque UUIDs.

The database uses logical relationships validated in the domain aggregate and committed transactionally. Scalar UUID references deliberately avoid DuckDB's restrictions on updating referenced principal rows; no alternate runtime persistence path exists.

Linked local Markdown files use `/api/spec-files` endpoints and add `specFiles` to workspace snapshots. See [linked specification contract](LINKED-SPECIFICATIONS.md) for preview/load/write/unlink payloads, local access rules and filesystem conflict semantics.

## Component notes

Notes keep what was discussed about a component, such as a call, apart from its specification. Workspace snapshots expose `notes[{id,projectId,itemId,title,heldOn,markdown,createdAt,updatedAt}]`, newest `heldOn` first.

POST /api/items/{id}/notes: expectedRevision, title?, heldOn?, markdown. Adds a note to a task or component in the item's project.
PATCH /api/notes/{id}: expectedRevision, title?, heldOn?, markdown. Replaces all three fields.
DELETE /api/notes/{id}?expectedRevision=: permanently removes one note.

`title` is trimmed and may be empty (at most 200 characters). `heldOn` is an optional ISO date. `markdown` is required raw text, stored exactly as sent, up to 2 MB; send an empty string for a blank note. Notes never change the specification, workflow status, dates, hierarchy or layout. Each change advances the project revision; stale revisions return 409 without changing data. Deleting a task subtree or project removes its notes.



`POST /api/projects/{id}/plan-imports` accepts `expectedRevision`, `source` (a stable, nonempty plan name), `sourceHash` (lowercase SHA-256 of the original Markdown) and a nonempty `items` array. Each item supplies `key`, `title`, `parentKey` (null for components), `specJson`, `priority`, `dependencyKeys` and native `criteria`. An optional `existingItemId` explicitly adopts an existing task in this project without editing it. Parent and dependency keys refer to entries in this draft; they need not be ordered.

The entire import uses one `IWorkspaceStore` transaction. Missing references, invalid criteria, repeated keys, hierarchy/dependency cycles or a stale revision reject the whole import. New items use the configured initial workflow status, with no inferred dates, estimates or assignees. Acceptance criteria use the existing factory criterion contract; incomplete criteria remain flagged for clarification.

Workspace snapshots expose `planImports[{id,projectId,itemId,source,sourceHash,key}]`. The tuple `(projectId,source,key)` identifies an imported item independently of its editable text and progress. Subsequent imports preserve that item, including its specification, hierarchy, assignments, acceptance criteria and dependency links. A changed source hash remains visible against the original receipt; changed or removed requirements are **not automatically reconciled**. Additional keys create additional work. Deleting a task/subtree or project removes the associated identities. An interrupted response must be reconciled by reading the workspace before retrying.

The browser extracts requirement/task tables, numbered steps and Markdown checklists locally, then submits the reviewed structured draft. Narrative-only plans need an explicit breakdown first. Source labels such as P0 are preserved in specifications rather than silently mapped onto app priorities. Dependencies are extracted only from explicit dependency columns or `Depends on:` text and can be edited in the preview. The complete source plan is preserved in the first component specification.

Agent providers include `codex`, `claude` and `gemini`. Project connection `settings` stores independent model defaults for each provider. Gemini uses the installed Antigravity CLI (`agy`) and its authentication. `/api/agents/providers` advertises configured effort levels; unsupported effort inputs return 400. Dispatch, continuation, cancellation, review and revision rules are shared across providers. See [agent execution](AGENT-WORKFLOW.md#gemini-through-antigravity-cli).

### Guided factory setup

See [guided setup and transaction semantics](FACTORY-SETUP.md#contract-and-validation).
Preview saves nothing; setup publishes and optionally attaches a task atomically.
Reusing a reviewed setup never starts execution or changes planning/task status.
The generated OpenAPI document contains the four setup operations and typed inputs.
