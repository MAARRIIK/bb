---
kind: instruction
title: bb Guide — Projects
summary: Command reference for project CRUD, teams, attachments, and sources.
intent: Provide complete project command documentation for agents.
editingNotes: Keep flags accurate against the CLI implementation.
---

Project commands

A project maps to a code repository. All threads belong to a project.

bb project list List ordinary projects
--include-personal Also include the personal project
bb project discover Find recently used git repos
--machine <id-or-name> Machine to scan (default: local)
--host <id-or-name> Alias for --machine
bb project history <id> List prompt history
bb project reorder <id> Reorder in the sidebar
--after <id> Previous project, or omit for start
--before <id> Next project, or omit for end
bb project create --name "..." [options]
--root <path> Project source path
--machine <id-or-name> Bind the path to a connected machine
--host <id-or-name> Alias for --machine

An explicit machine/host selector accepts an exact ID or unambiguous name and
binds --root to that machine. Omitting the selector preserves the existing
local CLI machine fallback (normally the server machine).

bb project team destination <threadId> Read the effective chat destination
bb project team list <projectId> [--summaries] [--controller-route] Read definitions and current binding. The controller route reports the attached graph ID and revision only if the chat compiler accepts its structure and all roles have bindings. It is null otherwise. The server checks host, permissions and account availability again at dispatch. Optional summaries include status, task counts and the latest request and thread IDs for the latest request per team in visible, non-archived project threads.
bb project team show <projectId> <teamId> Read one definition
bb project team archive <projectId> <teamId> --team-revision <revision>
                                  Archive an unused team; detach it first
bb project team save <projectId> --client-file <path>
JSON request: { definition, expectedRevision }; null creates revision 1.
Updates require the current expectedRevision and definition.revision + 1.
Optional assignment { attached, expectedRevision } changes the project binding in the same transaction. Use its binding revision or null for a missing binding. Detach only the saved team.
bb project team attach <projectId> <teamId>
--team-revision <revision> Exact definition revision to attach
--binding-revision <revision-or-none> Current binding revision; none if absent
bb project team detach <projectId> --binding-revision <revision-or-none>

Team commands print JSON; --json also enables structured errors. Read list before changing a binding. A detached
binding keeps its revision and a null teamId; use that revision when attaching
again. Changes affect future chat submissions; already accepted work keeps
its frozen definition, accounts and placement. Definitions use the strict
AgentTeamDefinition contract, including explicit provider/model/reasoning,
permissions, accountBindingId, instructions and delegation for each role.
Save reads only the named file on this CLI machine. Team configuration requires
owner access; machine credentials cannot read or change it.

Controller graph drafts may include workspacePolicy with version: 1,
ownership: "exclusive-workspace", and assignments for every role. Each
assignment names roleId and environment: { type: "origin" } or
{ type: "reuse", environmentId }; the chief uses origin. Provision a new
workspace/worktree through the existing environment service before assigning
its ready ID. The private regions runtime freezes host/cwd/worktree identity
at acceptance and queues overlapping writers, including ordinary threads.
It does not create role workspaces during inference or merge worktrees.
Saving this policy does not enable public graph execution.

bb project show <id> Show project details
Accepts proj_personal to inspect Personal.
bb project update <id> Update a project
--name <name> New name

bb project delete <id> Delete project and all threads
--yes Skip confirmation

Global prompt history:

bb prompt-history list [--cursor <cursor>] [--limit <number>]

Lists accepted prompts across projects and threads newest first. Pass the
returned cursor to continue from the next page.

Prompt history omits prompts larger than 256 KiB.

Discovery:

bb project branches <id> --host <id> List branches for a machine source
bb project paths <id> Search workspace paths
bb project files <id> List workspace files
bb project content <id> <path> Read file content (binary is base64;
--json reports contentEncoding)
bb project commands <id> --provider <id>
List commands and skills
--machine <id-or-name> Target project source machine
--host <id-or-name> Alias for --machine
--environment <id> Target environment workspace

The machine/host and environment selectors are mutually exclusive. An
environment selects its owning machine and workspace; otherwise an explicit
machine selects that machine's project source. Omitting both intentionally
falls back to the server machine's project source.

Personal file access (`paths`, `files`, `content`) requires an explicit
--environment <id> belonging to Personal. Personal has no default project
source; the selected environment must be ready.

Path and file searches honor Git ignore rules, including local and global
exclusions; tracked and non-ignored untracked files, including hidden files,
remain searchable. Non-Git workspaces use filesystem listings. Use
`bb file list|paths` for listings that include ignored files.

Attachments:

bb project attachment upload <id> Upload bytes from the CLI machine
--client-file <path> Path read on this CLI machine
--filename <name> Attachment filename override
--mime-type <type> MIME override (otherwise inferred)
bb project attachment download <id> <attachment-path>
--client-file <path> Destination on this CLI machine

Uploads use multipart bytes and return a server-managed attachment DTO. Pass
its relative `path` to thread --file/--image input. Thread --file and --image
upload absolute paths and file: URLs from the CLI machine automatically;
relative values remain existing server attachment paths.
Uploads are limited to 35MB per file.
image/heic and image/heif uploads are rejected because no renderer or
provider can decode them; convert them to JPEG or PNG first. There is no
command to list or remove project attachments.

Sources:

Projects can have multiple machine-local path sources.

bb project source add <projectId> Add a source
--path <path> Local path
--clone Clone the project's Git remote
--remote-url <url> Git remote override for --clone
--target-path <path> Destination override for --clone
--machine <id-or-name> Target machine (--host is an alias)
--default Set as default source

Explicit project source selectors must name a connected machine. Omitting
the selector preserves the same local CLI machine fallback as project create.

bb project source update <projectId> <sourceId>
--path <path>
--default

bb project source delete <projectId> <sourceId>

A live project must retain at least one source; a project pending deletion
may remove its last source.

bb project team activity <threadId> Read accepted team activity
--request <id> Select a request belonging to this origin (managed threads stay bound to their own request)
--limit <count> Page size, 1-100 (default50)
--cursor <cursor> Continue the opaque cursor returned by the previous page
The read uses sdk.experimental_agentTeams.activity and reports configured roles separately from task/execution/attempt and actual providerRunId (native turn ID), provider source and dispatchExecutionId. Each item is one managed input; generationCurrent is a generation comparison, not permission to dispatch. Missing native IDs remain null. Native success and an accepted result verdict are separate facts. Diagnostic codes omit prompt/output/failure text and credentials. This read does not enable public graph execution.

Archiving uses the exact current definition revision. It hides the team from future configuration without deleting accepted request snapshots, history or running work. A bound team must be detached explicitly; a stale revision is rejected.

Project settings provide a keyboard form for graph v1/v2 nodes, links, joins and limits, alongside role instructions and execution settings. Saving validates the graph and creates a new revision. For controller graphs, the single controller uses the chief role and stages use worker roles. Public graph execution remains unavailable; graph drafts cannot be attached as a chat destination. Accepted requests keep their original definition.

The Agents page and the thread's Team execution tab use the same activity read. Each row keeps the exact task/execution/input identity; transitions include the edge ID and actual source input/execution when known. The graph comes from the accepted snapshot, with source arrows only for matching visible attempts. Refresh failures retain explicitly stale data, and new generations restart paging. Runtime IDs and verdicts are available under Diagnostics; Open execution opens the corresponding managed thread. The UI shows the latest accepted request and at most 2000 rows; use the CLI for an explicit request or cursor.
