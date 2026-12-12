**English** | [繁體中文](durable-runs.zh-TW.md)

# Durable runs

> **Status: built (2026-12-12), schema 71.** What Temporal gives a workflow that matters to Harness Relay (one record of each run, timers that outlive the process, signals acted on once, a watchdog for a hung worker, a history cut down, a log of what happened), built on Harness Relay's own SQLite database and scheduler, without Temporal Server and without replay. It takes the place of six mechanisms that each kept part of a run's state their own way. The code: `src/server/durableRuns.ts`, `src/shared/durable.ts`, `src/server/heartbeat.ts`, `src/server/continueAsNew.ts`; the proofs: `bend/durable.bend`, `LAWS.bend` and `PROOF.bend` (section 13). See [Proposals](README.md) and [Tasks that run for days](multi-day-runs.md), whose A1 (a usage limit's reset), A4's remaining gaps, A7, B1 (a hung turn) and B3 (a fresh session's whole history) this closes, and whose A3 it eases (a reminder that the automation waits).

## 1. Why

Harness Relay had already built half of a durable runtime by hand. The worst of it was that the half was spread over six places, each keeping its own part of a run its own way:

| # | Where | What it kept | What went wrong |
| --- | --- | --- | --- |
| 1 | `conversations.resume` (`RunResume`, schema 67) | where a run's turns stood, with how many times it carried on and whether the stop was clean | only the team's turns: a run stopped during the team checks, a fix, the lead's review or with its queue next was lost; tracked goal runs and team designs kept nothing |
| 2 | `schedules.tracking.inFlight`, `tracking.retry` | a tracking schedule's run in flight, its retry | a second recovery path (`Scheduler.recover()`) beside the first, on another table, in another order; a restart's retry could lose to a time missed meanwhile |
| 3 | `conversations.pause` | a run waiting for the user | nothing reminded anyone; the run had no state of its own once paused |
| 4 | `turnRecovery.ts`, `passedOver` | the waits between retries, the models passed over for ten minutes | in memory: a restart forgot the models that failed, and a plan's usage limit simply failed the run, however soon it reset |
| 5 | the turn's time limit | 24 hours by default | the only bound on a hung CLI: one that stopped answering held its conversation for a day |
| 6 | `JobManager`'s job wakes | a job's end waiting in a held queue, looked at again every 30 s | in memory (`jobWakeRetries`): a restart forgot it; nothing kept a job's end from waking the team twice |

Besides the six, an automation's event or webhook call whose run failed was simply lost (A7), and a fresh session got the whole chat however long it was (B3).

## 2. What it takes from Temporal, and what not

Temporal Server is a separate service (a Go server and a database) with workers that replay a workflow's code deterministically from its event history. Harness Relay is one local process (the desktop app, `npm start`, Docker, WSL2) whose work is a set of CLIs with side effects in real folders, streamed live, steered and approved while they run. Replay does not fit: a turn of a CLI can neither be replayed nor made deterministic, and versioning replayable code would slow every change of the orchestrator. So this keeps Harness Relay's model (explicit state, saved at each step, read back at the next start) and takes Temporal's primitives:

| Temporal | Here |
| --- | --- |
| a workflow execution and its state | `durable_runs`: one record of each run, whatever started it, its status and phase checked by `canTransitionRunStatus()` and `canAdvancePhase()` |
| durable timers (`workflow.sleep`) | `durable_timers`, looked at by the scheduler every 15 seconds, each fired once |
| an activity's heartbeat timeout | `TurnHeartbeat`: a CLI that neither says nor writes anything for `turnHeartbeatMinutes` is stopped and its turn tried again |
| signals, with deduplication | `durable_signals`: an event trigger's find, a webhook's call, a job's end, recorded before they are acted on, by key, tried again within a cap |
| Continue-As-New | a fresh session's history cut down: the oldest messages as a summary, the newest as they are |
| the event history | `run_events`: a log of each run's life, for reading only; nothing is replayed from it |

## 3. The design

One owner for each fact, one path for each decision, one dispatcher for every timer.

### 3.1 The run record (`durable_runs`)

Every run has one record, from its start to its end: the user's message, Continue, Retry, an answer, an automation's set time, its **Run once now**, its event trigger or webhook, a background job's end, a team checks fix, a project task's wake (`origin`). It holds:

- **`status`**: `running`, `waiting_user` (a member asked the user), then one of `completed`, `failed` or `aborted`, which never change again (`isTerminalRunStatus()`).
- **`phase`**: `planning` (the lead designs the team), `turns`, `checks`, `auto_fix`, `lead_review`, `done`. It says where the run is, for the log and the view: nothing changes it after `done`, and it never goes back to `planning` (`canAdvancePhase()`). A run a restart carries on goes back to its `turns`; nothing decides by the phase.
- **`checkpoint`** (`DurableCheckpoint`), what a stop must not lose: where the turns stand (`resume`: `RunResume`, as before), the message it answers (`question`, so a run carried on, or a turn taken again, answers that one and never the chat's newest guessed), the tracking schedule's run it is while the schedule counts on it (`tracking`, once `tracking.inFlight`; with `retries` false for a schedule's message that joined another run, whose goal is still reported on at its end), the signal that started it, the step its end was about to take (`answerNext`, `autoFixNext`), how it ended when it hands over (`outcome`, below), and its language.
- **`resumes`** and **`clean`**: how many times in a row a restart carried it on, and whether the last stop left no CLI running (once in `RunResume`).

A conversation has at most one run that is not over: a new one ends the others (`createRun()`, `replacedRunStatus()`: one waiting for the user is `completed`, as answered; one that handed over ends as it ended; any other running is `aborted`, as replaced), with their timers and the signals delivered to them. A run's end decides its status in one place (`endRunRecord()`), and settles the signals it took.

Nothing is handed from one run to the next through memory alone. A run whose end starts the next (an answer, a fix, the queue, a turn taken again) **hands over**: its record stays `running`, with how it ended (`outcome`) and the step, until the record of the run it starts exists, which ends it as it ended (never as cut off), or until nothing starts after all (`endHandOver()`: the start failed, or nothing was left). Harness Relay stopping in between leaves the step for the next start (3.2). The record of a run, the signal that starts it and the timers its start takes over are one write (`createRun()`), made before the run holds the chat: a write that fails leaves no run holding it (the record ends `aborted` and the signal goes back as it was, the try not counted: `abortStart()`).

### 3.2 One recovery path

At startup, before the scheduler's first look, `Orchestrator.resumeInterrupted()` reads every record still `running` and `recoveryStep()` (`src/shared/durable.ts`, proved in `bend/durable.bend`) decides what becomes of it:

| Step | When | What happens |
| --- | --- | --- |
| `settle` | the conversation was taken for something else meanwhile, or nothing is left to do | the record ends `aborted` (as it ended, when it handed over); cut off during a team design, the team checks or the lead's review, which do not carry on by themselves, a note says what to press (send the message again, **Check again**, **Review again**) |
| `wait_user` | a member asked the user | the record waits for the answer (`waiting_user`) |
| `retry_tracked` | a tracking schedule's run, which the schedule still counts on | the schedule tries it again now (`retryTracked(…, restarted)`), before a time missed meanwhile |
| `hand_back` | turns are left, but the restarts in a row are used up | a note says to press Continue |
| `resume_session`, `resume_fresh` | turns are left, restarts too | the run carries on in its own record, counted first; in the members' sessions after a clean stop, in fresh ones after a crash |
| `answer`, `auto_fix`, `drain_queue` | its turns were over and its end was about to start the confirmed team, a fix or what waited in the queue (or had handed it over), while restarts are left | that run starts, handed over to as at a run's end: a stop again before its record leaves the step for the start after |

Every run that carries on holds its conversation from the moment that is decided, before the scheduler's first look, until it starts (the runs are set up all at once, none waiting for another, each let go however its start ends): a timer or an automation's time found due meanwhile waits, and a message the user sends goes in the queue, as for any run starting, answered when the run ends, or as soon as the conversation is let go when no run took it. The user's Stop on a run still being set up (this one, or any run) stops it as soon as it is a run, which then ends as any run stopped does. `Scheduler.recover()` and the separate in-flight path are gone: a tracking schedule's run is one record like any other.

### 3.3 Timers (`durable_timers`)

One table, one dispatcher: `Scheduler.durableTimersTick()` claims each timer that is due (`claimTimer()`: once, never early, never once cancelled) and hands it to `Orchestrator.handleDurableTimer()`, in the language of what set it. A timer claimed is `claimed`, not yet `fired`: it is fired with the record of the run it starts (`createRun()`, or `deliverSignal()` for a signal's retry), or once its handler is done; a claim that nothing took over when Harness Relay stopped is `pending` again at the next start (`releaseClaims()`, `releasedTimerStatus()`), so a turn put off, a signal's retry or a job's wake is never lost between its timer and its run. A `dedupe_key` keeps one timer for each purpose. A handler that looks again later (a held chat) sets the same timer again with a count of its looks (`payload.tries`); such a look has no entry of its own in the run log, which keeps when the timer was set, when it first fired and what was decided in the end.

| Kind | Set by | What it does |
| --- | --- | --- |
| `usage_reset` | a member's turn that ran out of retries and models on a plan's usage limit (3.4), one for each member of a conversation | that member takes its turn again, alone |
| `signal_retry` | an event's or a webhook's run that failed (3.6) | sends the same event again |
| `queue_retry` | a job's end held in a queue that lets go by itself | sends it once the hold ends, every 30 s, 60 times at most |
| `pause_reminder` | a member asking the user in a chat with an automation | once, 4 hours later by default (`pauseReminderHours`; 0: none, one already set included): a note that the automation's times are skipped until the answer, and a notification (push and inbox) of the question again |
| `model_cooldown` | a model passed over (`passOver()`) | fires nothing: the turn that picks a model reads it (`cooling()`), so a restart no longer forgets it |

The waits between a turn's retries stay in the turn (10 s to 2 min, `waitOrStop()`): a restart cuts the turn off anyway, and the run carries on through 3.2. A tracking schedule's retries stay the schedule's own time (`tracking.retry` and `nextRunAt`), which its own path already kept.

### 3.4 A member's turn put off until a usage limit resets

When a member's turn fails on a plan's usage limit with no retry and no other model or account left, and its provider says when the exhausted window resets (`ProviderUsage`, a window at 100% with `resetsAt`), that member's turn is put off rather than lost: a `usage_reset` timer is set at the reset plus a minute (`usage-reset:<conversation>:<member>`), and the reply says when, with a **Cancel** button. The timer is the one record of it: the reply's time (`ChatMessage.limitRetryAt`) is read from the pending timer whenever the chat is read (`Store.load()`), never saved with the message nor copied into a branch, so a reply never says a turn will be taken that nothing will take. The timer keeps what the run would have taken the turn with: its approvals (an automation that may approve nothing still refuses at once) and its automation (`unattended`). The run itself is not held: the rest of the team goes on, and the run ends as any run does, its team checks and the lead's review included. The put-off turn owns the failure: the event or webhook call that started the run is settled with it, never sent again too (`signalFailsWithRun()`).

At that time, through a restart too, `makeUpStep()` decides: the member takes its turn again in a run of its own (origin `usage_reset`), answering the message its failed reply answered (never the chat's newest guessed), with every other member whose turn was put off to the same moment, for the same message, to be taken the same way, whichever run put it off (its approvals, its automation: members of one account that ran out together; in relay mode each starts in turn, the run given a handoff for each; a turn for another message, or taken another way, is a run of its own, taken as soon as the one before ends), the models passed over for that account's limit no longer passed over (the limit has reset, however soon); or nothing happens if its reply is gone, or the member left the team or answered since (a message the user sent meanwhile, say: any turn the member takes, or its leaving, calls its put-off one off); or, while the chat is held, it waits: held by a run (under way, or being set up), it is taken as soon as that run ends, after what the user sent meanwhile; held by anything else (a question or an approval waiting, a design to confirm), it looks again every 30 s, 60 times at most, then gives up with a note saying to ask the member directly. A turn taken again that runs out once more fails as any turn: a run of origin `usage_reset` is never put off, a restart carrying it on included (it is its record's origin), so a member's turn is put off once at most and a limit never holds a chat in a loop. Never for another kind of error, a stopped run, a reset unknown, past or more than 7 days off (`usageResetWakeAt()`), or a tracking schedule's run (its schedule retries it). The user's **Cancel** (`DELETE /api/conversations/:id/messages/:messageId/limit-retry`) calls it off.

### 3.5 The turn's watchdog (`TurnHeartbeat`)

Every event of a member's CLI counts as a sign of life, and so does any output of its process, parsed or not (a log line, a chunk its adapter waits to complete: `withOutputActivity()` in `process.ts`, for the processes the turn starts however deep). One that says nothing for `turnHeartbeatMinutes` (15 by default, `RELAY_TURN_HEARTBEAT_MIN`, 0 turns it off) is taken for hung: its attempt is stopped and the turn goes through the usual retries (a `connection` error). It never fires while a tool call of the CLI's is under way (a build, a test run, a subagent, which may say nothing for long), nor while an approval or a browser hand-over waits for the user (`heartbeatExpired()`). The turn's time limit stays the bound on a tool call that never ends. The note of a turn stopped this way names the setting to raise (**Settings → Advanced → Runtime limits**).

### 3.6 Signals (`durable_signals`)

What starts a run from outside is recorded before it is acted on: an event trigger's find, a webhook's call, a background job's end. A key (`job:<id>`) keeps a job's end from waking the team twice. Its life: `pending`, `delivered` once a run takes it (with that run's id), then `completed` when that run ends however (it goes well, is stopped, is replaced, or leaves a turn put off until a usage limit resets, which then owns what is left: 3.4; the turn's timer names its run, so this holds for a run a restart carried on too, and whatever became of that turn, the user's Cancel included), or tried again when it fails by itself (`signalFailsWithRun()`): an event or a webhook call is sent again 2 and 10 minutes later by default (`signal_retry`: the runtime limit `eventRetryMinutes` for the first wait, five times as long for each later one), 3 tries in all by default (`eventRetries` 2, kept with the signal as it arrives; 0 turns retries off), each try counted whether or not a run took it, then `dead_letter` with a note saying to use **Run once now**. A webhook's call that was refused at once (the team busy) is settled: its caller heard 409 and calls again. An event found while the chat is busy is found again at the next look; a retry that finds it busy is tried again later, with a note saying so. A send that throws before any run took it settles its signal all the same, and what the send says never overrides a run that took the signal meanwhile. A signal is delivered with the record of the run it starts, in one write; a run that cannot start after all gives it back as it was. A job's end is never sent twice (its message is in the chat). What a signal carries (the event, the webhook's body) is cleared once it is settled or given up, and never goes out through the HTTP API; a delivered signal whose run is gone, or a pending one left an hour with no retry set, is settled when the tables are kept short (every hour).

### 3.7 A fresh session's history (Continue-As-New)

A member starting a fresh session (a new member, a model switched, a crash) used to get the whole chat. Past `freshHistoryMaxChars` (200,000 by default, `RELAY_FRESH_HISTORY_MAX_CHARS`, 0: the whole chat), `compactFreshHistory()` keeps the newest messages as they are (within 70% of the limit, the last one however long, and up to the newest 8 when they fit in the whole limit) and gives the older ones as one `<carry_over_snapshot>` block, made from the messages themselves with no model asked: the opening request, the user's latest message in that part, the message the turn answers when it is among them (`Run.usageQuestionId`), whole and as written, with who sent it (the user, an automation, a background job's end, Harness Relay for a fix or a project message; no other message is called the one being answered), the tracked goal with its 5 latest notes, the files changed, the files the user attached in those messages (each with the path to read it from, the 40 latest), the first line of the 10 latest replies, and the questions and steps still open, escaped as data like every block of the prompt. The turn gets the files of the messages it keeps, and of the one it answers when that one was summarized, as it would have with the whole chat (images shown, the attachments folder readable). The summarized messages stay in the chat for the user, not in the session: as Temporal's Continue-As-New carries a workflow's state into a new run and leaves its history behind, the session carries the summary on (an earlier design also gave each turn a file of them, which kept the session's sandbox paths changing and was taken out). What a member's session holds is decided in one place, `attemptSession()`, for the catch of an attempt that failed or was stopped, for what is saved whenever it changes while it runs and for what the turn leaves, so that a crash leaves what a failure would. Whether the member said something counts in the running attempt only. A session from before is kept as it was until its member says something in it, then with what the attempt gave it; a session the attempt began and in which its member said nothing is let go and never saved, and the next attempt begins another, cut down the same way; once the member said something there, it is kept with what it was given. A session a fresh retry set aside comes back while the turn has none the member spoke in, in its own account. Whichever session the record names holds the turn's own reply, a failed one too, written before the record is, so it is never sent its own words as news; with none, the next fresh session reads the reply. The member counts them all as seen, so its next turn, in its session, gets only what is new. A resumed session is never cut down: it already holds the chat.

### 3.8 The run log (`run_events`)

Each run's life, appended as it goes: started, phases, paused, carried on, ended; each turn's start, retries, model switches, failure, watchdog, put off for a usage limit and taken again; timers and signals. For reading only (nothing is replayed from it), and never a message's or an error's text: only names, kinds, counts and ids. The newest 500 entries a conversation are kept, the newest 50 runs that are over, and spent timers, models' cooldowns long over and settled signals for 30 days: at startup and every hour while the server runs.

### 3.9 Before and after

| # | Before | After |
| --- | --- | --- |
| 1 | `conversations.resume`, the team's turns only | the run record's `checkpoint.resume`, `resumes` and `clean`; every phase and origin has a record; a stop after the turns still starts what came next, handed over until the next run's record exists; a stop during a team design, the team checks or the lead's review ends the run with a note saying what to press |
| 2 | `tracking.inFlight` and `Scheduler.recover()` | the run record's `checkpoint.tracking`, recovered by `recoveryStep()` like any run; the schedule keeps only its retry time |
| 3 | `conversations.pause` | stays the one store of what the pause holds; the record says the run waits (`waiting_user`), and a `pause_reminder` timer says so once, in the chat and as a notification |
| 4 | `passedOver` in memory; a usage limit failed the run | `model_cooldown` records in `durable_timers`; a member that hits a usage limit with a known reset takes its turn again once it resets (`usage_reset`), while the team goes on |
| 5 | the turn's 24 h limit alone | `TurnHeartbeat` within it, fed by the CLI's events and its process's output |
| 6 | `jobWakeRetries` in memory | `queue_retry` timers; a job's end is a signal, acted on once |

## 4. The database (schema 71)

Migration 71 adds `durable_runs`, `durable_timers`, `durable_signals` and `run_events`, each deleted with its conversation, and `cli_session_grants`, what each Muse Code session was made with (hashed), so that a session resumes after a restart only under the same. It moves what was in flight when the older version stopped: each valid `conversations.resume` becomes a `running` record (its `resumes` and `clean` moved onto the record), and each `tracking.inFlight` a `running` record of the chat it ran in, with its `tracking`; then both are cleared. A run an older version stopped so carries on as it would have. A conversation that had both keeps the turns (one run at a time): the schedule's goal goes on at its next time. A member's turn put off until a usage limit resets is its `usage_reset` timer alone: no column of `messages` keeps it.

## 5. The HTTP API

Three routes, behind sign-in like every other:

- `GET /api/conversations/:id/durable`: the conversation's run now, its latest runs, its pending timers, its latest signals (without what they carry) and its log (`DurableConversationView`).
- `GET /api/conversations/:id/runs/:runId/events`: one run's log; 404 for a run of another conversation.
- `DELETE /api/conversations/:id/messages/:messageId/limit-retry`: the reply's **Cancel**: its member's turn put off until a usage limit resets is called off (3.4).

There is no route to start or wake anything: the orchestrator alone changes the records.

## 6. Proofs (Bend 2)

`bend/durable.bend` models the decisions, `LAWS.bend` states them and `PROOF.bend` proves them (section 13); `test/bend-verify.test.ts` runs the compiled model against `src/shared/durable.ts` on every input. What is proved:

- An ended run (`completed`, `failed`, `aborted`) never changes again; `done` is the last phase and `planning` never comes back.
- Recovery: a conversation taken meanwhile settles; one waiting for the user never carries on; a tracking schedule's run goes to its schedule; turns are handed back at the limit and when it is 0; a pending step never runs past the limit; a run with nothing left settles; after a crash the members start fresh, after a clean stop they resume.
- A timer fires once, never early, never once cancelled.
- A member's turn is put off only for a usage limit, never once stopped, at most once (never a turn taken again), only for a reset to come within its cap, and always then; taken again as soon as the chat is free, never while it is held, never once the member spoke or its reply is gone, looked at again while looks are left, then given up.
- The signal of a run that ends fails with it only when the run failed by itself and nothing else carries its work on: never when a turn of it was put off, the run was stopped or a member asked the user (one failure, one owner).
- The pause reminder is never sent once the user answered, nor once the automation is off.
- The watchdog never fires when off, while the user is waited for or during a tool call.
- A signal settled or given up is never acted on again; one is never tried past its cap; a failed one below it is tried again.
- A history is cut down only for a fresh session, only when on and only past the limit; always then.
- What a member's session record holds, while an attempt runs (so what a crash leaves) and between attempts: each session named with what it holds, never a begun one with what came before (resumed, it would be sent the whole chat again); one from before kept, with what it held until the member speaks in it, then with what it was given; before the member says anything, what the record held as the attempt began (so a crash then leaves it as it was); one it began kept with what it was given once the member spoke there; and the session a fresh retry set aside back while the turn has none the member spoke in; every session the record names holds the turn's own reply, a failed one too; a record with no session does not.
- The user's Stop marks the claims on a chat held when it is pressed: never one made later, never one let go before, always one held then. Harness Relay stopping marks clean the run a claim held then names, and none else.

## 7. What it does not do

- **No Temporal Server, no replay**, for the reasons in section 2.
- **No UI for the log yet**: the records are read through the routes above. A run's panel in the chat could show them later. (AgentsView reads the CLIs' own sessions, not these records: it shows what each member did in its turns, not the run's statuses, timers or signals.)
- **A turn taken again after a usage limit is its members' alone** (those its run put off to that moment): the run it failed in has ended, with its checks and review. If others' work depended on its answer, ask them again once it came.
- **A tool call that never ends** is still bounded only by the turn's time limit: the watchdog leaves tool calls alone (whatever their output).
- **A tracking schedule's run is not put off** for a usage limit: its schedule's retries and next times already take it up.
- **A fresh session reads the older messages only as a summary**: a detail it leaves out is not in the session (the user sees the whole chat, and can say it again). Should it matter, a later tool of Harness Relay's own could read them on request, through the gateway's token for the turn, without touching the sandbox.
