# SyncPulse

**AI-to-Jira daily reconciliation inbox with human-in-the-loop approval.**

[![Platform](https://img.shields.io/badge/Atlassian-Forge-0052CC?style=flat-square&logo=atlassian&logoColor=white)](https://developer.atlassian.com/platform/forge/)
[![UI](https://img.shields.io/badge/UI%20Kit-%40forge%2Freact-2684FF?style=flat-square)](https://developer.atlassian.com/platform/forge/ui-kit/overview/)
[![Protocol](https://img.shields.io/badge/Rovo-MCP%20%26%20Agent-6554C0?style=flat-square)](https://developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/)
[![Runtime](https://img.shields.io/badge/Runtime-Node.js%2026.x-339933?style=flat-square&logo=node.js&logoColor=white)](https://developer.atlassian.com/platform/forge/runtime-reference/nodejs-runtime/)
[![License: MIT](https://img.shields.io/badge/License-MIT-F4B400?style=flat-square)](./LICENSE)

SyncPulse connects **Cursor**, **Claude**, **Microsoft Copilot**, and **Atlassian Rovo** to Jira through a single Forge MCP endpoint. As you build, commit, and deploy across AI coding sessions, SyncPulse semantically matches your work to open Jira tickets, drafts clean summaries with commit/PR links, flags untracked work as new tasks, and queues everything in a native Jira **Daily Sync** inbox.

**Nothing touches Jira until a human clicks Approve.**

---

## Why SyncPulse?

Modern developers split their day across multiple AI coding assistants. By the end of the day, code is merged and deployed — yet the sprint board still shows tickets stuck in **To Do**, comments are missing, and side fixes go completely untracked.

SyncPulse bridges that gap without sacrificing trust:

- **One shared MCP endpoint** for Cursor, Claude, Copilot, and Rovo.
- **Strict human-in-the-loop safety** — AI proposals are staged in Forge KVS, never written directly to Jira.
- **Project-agnostic semantic matching** — matches exact Jira keys first, then technical entities, files, and specific tokens across any codebase or domain.
- **Done-transition guardrail** — brainstorming or questions never mark a ticket Done; only explicit completion signals (`fixed`, `merged`, `deployed`, `tested`, `finished`, `resolved`, `shipped`) propose a Done transition.
- **Out-of-Jira reminders** — gentle desktop/phone push notifications (via `ntfy.sh`) and Slack/Teams webhooks with an **Open Daily Sync** button so you never forget to review before wrapping up.

---

## End-to-End Walkthrough

### 1. Starting Point — Assigned Jira Backlog (Before Coding)

Open sprint and backlog tickets assigned to the developer are all still sitting in **To Do** (`DP-9` is our target ticket for this coding session).

![Step 1: Assigned Jira Backlog before coding](docs/images/01-jira-backlog-before.png)

### 2. Clean Daily Sync Inbox Before Work

Before starting AI coding sessions, the **Daily Sync** Jira project page shows today's reconciliation statistics (`Pending today`, `Approved today`, `Dismissed today`) and a clear **Review Inbox** ready for incoming proposals.

![Step 2: SyncPulse Review Inbox clear before work](docs/images/02-review-inbox-clear.png)

### 3. Open Jira Tickets Tracked in SyncPulse

The **Open Tickets** tab keeps every unfinished sprint/backlog ticket visible in collapsible accordions (**No AI activity today** and **Still open — updated today**). Click any ticket key or title to inspect its full Jira description, or use one-click **In Progress**, **Mark Done**, and **Add note** actions.

![Step 3: Open Jira Tickets tracked in SyncPulse](docs/images/03-open-tickets-tracked.png)

### 4. AI-Matched Update + Untracked Work Flagged for Human Approval

After coding and deploying in Cursor (or Claude/Copilot/Rovo), SyncPulse automatically queues proposals in **Review Inbox**:

- **Matched existing ticket (`DP-9`)** — proposes moving status from **To Do → Done**, drafts a clean bulleted comment with the linked commit URL, and attaches collapsible **AI evidence**.
- **Untracked work** — detects an additional backend commit that did not match any open ticket and proposes creating a **New Task** (enforcing Jira's 255-character summary limit).

Developers can edit title, status, or comment directly on the card, open **Preview & Edit** to reassign to any open ticket, **Save** edits without touching Jira yet, **Dismiss**, or click **Approve**.

![Step 4: AI-matched update and new untracked task awaiting human approval](docs/images/04-ai-matched-human-approval.png)

### 5. Approved & Synced Live to Jira

One click on **Approve** executes the transition in Jira, posts a structured Atlassian Document Format (ADF) comment with the clickable Commit/PR link, and records the audit trail.

![Step 5: Approved and synced live to Jira](docs/images/05-approved-synced-jira.png)

---

## Key Capabilities

| Area | What SyncPulse Provides |
| --- | --- |
| **Review Inbox** | Full-width editable proposal cards with status transition preview, inline status dropdown, editable comment/description, commit link, collapsible AI evidence, and single-click **Approve** / **Dismiss** / **Approve all**. |
| **Preview & Edit Modal** | Reassign any proposal to any open ticket in the project (or switch to **Create new Jira Task**), enforce Jira's 255-char summary limit, **Save** pending edits to Forge KVS without mutating Jira, prompt to save or discard unsaved changes on close, and inspect collapsible **Current Jira Description** and **AI Session Evidence** accordions. |
| **Open Tickets Tab** | Tracks both quiet tickets (no AI activity today) and active in-progress tickets still open for follow-up AI matches, with clickable ticket detail modals rendering Jira ADF descriptions. |
| **Generic Semantic Matcher** | Exact ticket-key matching, technical entity extraction, ubiquitous-token down-weighting across open tickets, deploy/verification supporting-line folding, and server-side Done guardrails. |
| **Rovo Agent & Forge MCP** | Exposes 5 MCP tools (`sync_work_session`, `get-active-tickets`, `save-proposed-update`, `list-pending-updates`, `apply-update`) plus a native **SyncPulse Daily Sync Agent** in Rovo Chat (`syncpls`). |
| **Daily Review Reminders** | Hourly Forge `scheduledTrigger` checks your chosen review time, timezone, and active days — firing an in-Jira banner, optional **desktop/phone push** (`ntfy.sh`) with an **Open Daily Sync** action, and optional **Slack / Microsoft Teams** webhooks only when pending proposals exist. |

---

## Architecture

```mermaid
flowchart LR
    subgraph Clients["AI Coding Assistants"]
        C1["Cursor"]
        C2["Claude"]
        C3["Microsoft Copilot"]
        C4["Atlassian Rovo Chat"]
    end

    subgraph Forge["Atlassian Forge App (Node.js 26.x)"]
        MCP["Forge MCP & Rovo Actions<br/>sync_work_session · get-active-tickets<br/>save-proposed-update · list-pending-updates · apply-update"]
        Matcher["Semantic Matcher &<br/>Done Guardrail<br/>(src/lib/matcher.js)"]
        KVS[("Forge KVS<br/>Pending Queue &<br/>Reminder Settings")]
        UI["Jira Project Page<br/>Daily Sync (UI Kit)<br/>(src/frontend/index.jsx)"]
        Cron["Hourly Scheduled Trigger<br/>(reminderTrigger)"]
    end

    subgraph Targets["External & Product Surfaces"]
        Jira["Jira Cloud REST API v3<br/>Comments · Transitions · Issue Creation"]
        Push["Desktop / Phone Push (ntfy.sh)<br/>Slack & Teams Webhooks"]
    end

    C1 & C2 & C3 & C4 --> MCP
    MCP --> Matcher
    Matcher --> KVS
    UI <--> KVS
    UI -- "Only on Human Approve" --> Jira
    MCP -. "Read Open Tickets" .-> Jira
    Cron --> KVS
    Cron -- "If pending > 0 at review time" --> Push
```

---

## MCP Tools

SyncPulse exposes five tools via Forge `rovo:mcp` and `rovo:agent`:

| Tool | Purpose | Mutates Jira? |
| --- | --- | --- |
| `sync_work_session` | Accepts a plain-text or bulleted work summary, optional `projectKey` (auto-detects across accessible projects if omitted), `sourceTool`, and optional `commitUrl`. Matches open tickets and stages proposals in KVS. | No |
| `get-active-tickets` | Fetches open sprint and backlog issues via `/rest/api/3/search/jql` across one or all accessible projects. | No |
| `save-proposed-update` | Directly queues a structured proposal (ticket key, action, comment, confidence, evidence) into Daily Sync. | No |
| `list-pending-updates` | Returns today's pending proposals and quiet open tickets with zero AI activity. | No |
| `apply-update` | Applies an explicitly human-approved proposal to Jira (transition, ADF comment, or new Task creation). | Only on explicit approval |

---

## Connecting Your AI Assistant

1. Open **Daily Sync** in your Jira project sidebar and switch to the **Setup & Settings** tab.
2. Copy your app's **SyncPulse MCP URL** (format: `https://mcp.atlassian.com/forge/<your-app-id>`).
3. Add it as a remote MCP server in **Cursor**, **Claude**, or **Microsoft Copilot**, and sign in with Atlassian once.
4. After completing or deploying work, prompt your AI assistant:

   > *"Sync my work to Jira"*

5. Open **Daily Sync → Review Inbox** (or click **Open Daily Sync** on your desktop reminder push), review/edit proposals, and click **Approve**.

---

## Local Development & Deployment

### Prerequisites

- Node.js 24+ (for Forge CLI)
- [Atlassian Forge CLI](https://developer.atlassian.com/platform/forge/cli-reference/) (`npm install -g @forge/cli`)
- An Atlassian Cloud Jira site where you have admin permissions

### Setup & Deploy

```bash
# 1. Clone the repository
git clone https://github.com/JuliaEzhik/syncpulse.git
cd syncpulse

# 2. Install dependencies
npm install

# 3. Authenticate Forge CLI
forge login

# 4. (If deploying as your own app) Register a fresh Forge app ID
forge register

# 5. Validate manifest and UI Kit code
forge lint

# 6. Deploy to development (or -e production)
forge deploy -e development

# 7. Install on your Jira site
forge install -e development
```

---

## Project Structure

```text
syncpulse/
├── manifest.yml              # Forge modules (projectPage, rovo:mcp, rovo:agent, actions, scheduledTrigger, permissions)
├── package.json              # @forge/api, @forge/bridge, @forge/kvs, @forge/react, @forge/resolver
├── LICENSE                   # MIT License
├── README.md                 # Documentation & end-to-end visual walkthrough
├── docs/
│   └── images/               # Annotated walkthrough screenshots (steps 1–5)
└── src/
    ├── index.js              # Forge resolver, MCP/Rovo action handlers, and hourly reminder trigger
    ├── frontend/
    │   └── index.jsx         # Daily Sync Jira Project Page (Forge UI Kit + ADS tokens)
    └── lib/
        ├── jira.js           # Jira Cloud REST API v3 client, ADF document builder, issue detail fetcher
        ├── matcher.js        # Generic semantic ticket matcher, commit extraction, Done guardrail
        ├── reminderPush.js   # Out-of-Jira reminder delivery (ntfy desktop/phone push, Slack, Teams)
        └── storage.js        # Forge KVS persistence for pending proposals, stats, and reminder settings
```

---

## Permissions & Privacy

SyncPulse requests only the permissions required for its features:

- **Jira Scopes**: `read:jira-work`, `write:jira-work`, `read:jira-user`, `storage:app`
- **Optional Outbound Egress** (used only when you enable reminders):
  - `ntfy.sh` — desktop/phone push notifications with an unguessable per-project topic
  - `hooks.slack.com` — optional Slack incoming webhook
  - `*.webhook.office.com`, `*.logic.azure.com`, `*.api.powerplatform.com` — optional Microsoft Teams webhook

---

## License

This project is licensed under the **MIT License** — see the [LICENSE](./LICENSE) file for details.
