**English** | [繁體中文](meetings.zh-TW.md)

# Meeting notes

> **Status: not started; a survey, and the redesigned UI/UX and technical proposal integrated into Harness Relay's workflow.** See [Proposals](README.md) and the interactive prototype [`design/preview/meetings.html`](../../design/preview/meetings.html).

What it would take for Harness Relay to do what [Grok Bot's meetings](https://docs.x.ai/grok-bot/meetings) do: a team that takes notes of the user's Google Meet, Zoom and Microsoft Teams calls, answers questions about a call while it goes on, and gives a summary and action items once it ends, which it can then send on. And which routes into a meeting there are for a program on the user's own computer with no public address, and what each would ask of Harness Relay's defences.

## How this was found

A survey on 2026-11-23 of Harness Relay's code, of xAI's Grok Bot documentation, and of the documentation, changelogs and developer forums of Microsoft, Google, Zoom, Apple, Electron, whisper.cpp and the meeting bot services, checked again by a reviewer who had not done it (the code's claims against the code, the load-bearing sources fetched again, every link opened). Nothing was installed, signed in to or run, but for reading the installed desktop app's Info.plist. Each finding about another product has a label:

- **docs**: in its maker's documentation, changelog, announcements or published code;
- **reported**: only in the press, a forum (the maker's own included) or a third party's write-up;
- **unsure**: not confirmed; to be checked before anything is built on it.

What is said about Harness Relay itself cites its file, and has no label.

## What Grok Bot does

From [its meetings page](https://docs.x.ai/grok-bot/meetings) and the pages next to it (**docs**; several of those pages still carry another product's names and addresses, so these are the docs' claims, not behaviour seen):

- It joins a Google Meet, Zoom or Teams call as a participant named "*name* (*your first name*'s Bot) - transcribing", whom the host admits. "It listens, takes notes, answers questions in the meeting chat, and sends you a summary and action items when the call ends." Nothing says it speaks.
- It is sent three ways: a meeting link pasted into its chat (and a card approved), its following the user's calendar, or a routine (whose bot takes notes but does not answer in the chat).
- Each meeting has Disable Interactivity (notes only; before it joins), Cancel and Quit. A past meeting's summary and transcript can be asked for later; a long report goes on a page.
- When someone in the meeting asks for something it held back, it tells its owner who asked and offers to send it; it never shares the owner's credentials in a meeting.
- An admin turns meetings off for a whole organization. No API, recording vendor, consent notice (beyond the name), limits or languages are documented.

## What exists today

- **Voice input** (`src/server/voice.ts`): whisper.cpp's `whisper-server`, installed from Settings (from Homebrew on macOS; elsewhere a pinned release, checked by SHA-256, as each model is), started on 127.0.0.1 on a random port under a random path prefix with `--no-timestamps`, and stopped when unused. It takes one recording of up to 120 seconds at a time (`VOICE_MAX_SECONDS` in `src/shared/types.ts`), which the page sends as a base64 WAV in JSON (`POST /api/voice/transcribe`, within `VOICE_MAX_BASE64` in `src/server/app.ts`); for Chinese, with a prompt that has it written in Traditional characters (`whisperLanguage()`). The page records the microphone alone (`src/web/recorder.ts`).
- **The desktop app's media** (`permissionAllowed()` in `desktop/src/lifecycle.ts`): the server's own pages may have the microphone, and no other media. Its resource-access entitlements are the microphone's and Apple Events' (`desktop/entitlements.mac.plist`); Harness Relay sets the microphone's and Apple Events' usage descriptions (`extendInfo` in `desktop/electron-builder.yml`, translated in `desktop/macos/*.lproj/InfoPlist.strings`), and Electron's own Info.plist adds generic ones, `NSAudioCaptureUsageDescription` ("This app needs access to audio capture") among them, as the installed app shows. It runs Electron 45 and is signed ad hoc.
- **Calendars** (`CalendarEvent` in `src/server/connectors/caldav.ts`, `graphEvent()` in `graph.ts`): an event's title, times, location, description and attendees, but not its online meeting. Graph's `onlineMeeting`, `isOnlineMeeting` and `onlineMeetingProvider` are not asked for, and its description is only the start of the body (`bodyPreview`); iCalendar's `CONFERENCE` is not read. A meeting link is there only when it is in the location or that description.
- **An automation that starts before an event** (`checkCalendar()` in `src/server/watch.ts`): the events about to begin, each once, as an `<event>` block of data. Nothing starts when an event ends.
- **A Microsoft account that signs in with OAuth** (`microsoftProvider()` in `src/server/oauth/providers.ts`): Graph's calendar (`Calendars.ReadWrite`) and Teams reads (`Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`). No meeting, transcript or recording scope.
- **Teams posts** (`src/server/connectors/teams.ts`, `messaging.ts`): through Microsoft Graph PowerShell's posting session (`ChatMessage.Send`, `ChannelMessage.Send`), `teams_send_message` proposes a message for a chat or channel named by a copied message link. It is a `send` tool, so it waits in the outbox for the user's confirmation in every permission. A Teams meeting's chat is a chat, but `destinationFromLink()` refuses a meeting's join link (`/l/meetup-join/…`), although a classic one holds the chat's thread (**unsure**: posting not tried with a meeting's chat).
- **Google Drive** (`src/server/connectors/apps.ts`): `drive_search` and `drive_read_document` (`drive.readonly`) could already read the transcripts and Gemini notes Meet saves as Docs, where the account may open them (**unsure**: not tried with those Docs).
- **Text from elsewhere**: a tool's result from outside is given to agents in a block that says it is data, whose tags a text inside cannot close (`dataBody()` in `src/server/gateway.ts`); RLM mode (`src/server/runCode.ts`, Settings → Labs) reads a long text in parts.
- **The browser tools** (`src/server/browser/`): a headless Chromium per conversation with a profile of its own, every connection through Harness Relay's proxy, WebRTC kept to it with no UDP of its own (`--force-webrtc-ip-handling-policy=disable_non_proxied_udp`), no microphone, its sound muted (`--mute-audio`).
- **Existing UI shell and design language** (`design/design-language.md`): the sidebar and home page share a unified **New chat** primary button with a `▾` split menu (`src/web/components/createMenu.tsx`); chats already have a resizable right-hand side-panel slot (`--preview-width` and `PanelDivider.tsx`, shared by Files, App Preview and Computer, turning into a full-screen overlay on narrow screens with a uniform `DialogClose` **Close** button); the notification inbox (`InboxDialog.tsx`) gathers alerts and proactive suggestions; Projects and Boards (`TaskBoard.tsx`, `#/task/<id>`) let related chats share a folder and task cards; and post-run delivery already uses result cards (`ResultCard.tsx`), outbox decision cards (the single amber highlight on screen), schedule proposals (`<schedule>` + `ScheduleDrawer.tsx`) and long-term memory.

## What is missing

- Capturing what the others in a call say (the meeting app's sound), on any system.
- Transcribing a long recording as it goes, and keeping the transcript: who said what, and when.
- A meeting as something a conversation has: its card and controls, its transcript given to agents, its summary.
- A calendar event's meeting link and meeting (Teams' online meeting, Meet's conference), and anything that happens once a meeting ends.

## The routes into a meeting

| Route | Platforms | Live | What it needs | What stands in the way |
| --- | --- | --- | --- | --- |
| A. **On this computer**: the user's microphone and the meeting's sound, transcribed by whisper.cpp | every app, and meetings in person | yes | the desktop app's system audio permission, or a tab shared in Chrome or Edge | the user's own computer, and the user there; telling the others is the user's to do |
| B. **The platform's transcript**, read after the meeting | Teams, Meet, Zoom | no | work or school accounts with transcription on; the scopes below | admin consent (Teams); the organizer or host only (Meet's list, Zoom); minutes to hours late |
| C. **A bot service's participant** (Recall.ai, Attendee, Vexa, Meeting BaaS, Skribby) | all three | only with a public endpoint | an account and a key; $0.30–0.50 an hour, transcription extra | everyone's audio to a third party; 2026's rules for bots (below) |
| D. **A bot of Harness Relay's own**: the browser tools, or one like joinly | Meet, Teams | yes | a browser with media, signed in | as C, and the browser tools' defences |
| E. **The platforms' live APIs** | — | yes | a public URL (Zoom RTMS's webhook), Windows Server media bots in Azure (Teams), the developer preview's enrollment (Meet Media API) | none reaches a server on 127.0.0.1; Meet's Media API ends on 2027-01-15 |

### A. On this computer

What each system gives:

| System | The meeting's sound | One app only | Permission |
| --- | --- | --- | --- |
| macOS 14.2+ | Core Audio process taps (`AudioHardwareCreateProcessTap`); Electron's `audio: 'loopback'`, a tap since Electron 39 (**docs**) | by process, by bundle ID on macOS 26; not a browser's tab, whose sound comes from a helper process (**docs**, **reported**) | "System Audio Recording Only", with `NSAudioCaptureUsageDescription` in Info.plist and no entitlement (**docs**). No API asks for it or tells beforehand whether it was given (an Apple engineer on its forums, **reported**); through Electron, a refused permission gives an audio track that is already `ended` (**docs**). Electron's route asks for a video track as well, so probably for Screen Recording too (**unsure**) |
| Windows | WASAPI loopback, Electron's `loopback` (**docs**) | process loopback from build 20348, in practice Windows 11 (**docs**, its pages disagree on the build) | none asked (**reported**) |
| Linux | the PulseAudio or PipeWire monitor (`parec -d @DEFAULT_MONITOR@`, `pw-record`) (**docs**) | by stream | none: any process of the user's may record it. Electron has no loopback on Linux, and Chromium hides monitors from `getUserMedia` (**docs**) |
| A browser | Chrome and Edge: a tab's sound (`getDisplayMedia`) on every desktop system (**docs**); the whole system's on Windows and ChromeOS, and on macOS 14.2+ from Chrome 141 (**reported**) | the tab | the share picker each time, its audio box ticked; Firefox and Safari share no sound (**docs**) |

- Ad hoc signing: macOS ties a privacy grant to the app's signature, so an ad hoc signed app loses its grants at each update (**reported**, Apple's developer support on its forums, about Screen Recording); whether the system audio grant goes the same way is **unsure**.
- Me and them: the microphone and the meeting's sound captured apart tell the user from the others, as Granola and OpenWhispr do (**reported**); whisper.cpp's `--diarize` labels a stereo recording's two channels as two speakers (**docs**). Without headphones the microphone hears the others too, and Chromium's echo cancellation removes only what Chromium itself plays (**unsure**).
- Transcribing as it goes: `whisper-server` has no streaming endpoint, only `/inference` for a file, and takes `--vad` (Silero, with a model file of its own) (**docs**); its `whisper-stream` example reads an SDL microphone only (**docs**, its source). So pieces cut at pauses, of a few seconds to 30, within voice input's limit. The encoder alone takes 21–256 ms on a 30-second window with large-v3-turbo or smaller on M2 Ultra to M5 Max (whisper.cpp's own benchmarks, **docs**); decoding comes on top, and nothing was measured on the base chips or on a CPU build.
- Taiwanese Mandarin mixed with English: Breeze-ASR-25 (MediaTek, Apache-2.0, a Whisper large-v2 fine-tune), with community GGML conversions (**docs** for the model, **reported** for the conversions). Apple's `SpeechTranscriber` (macOS 26+) has zh-TW, one locale per transcriber, from Swift only (**docs**, **reported** for zh-TW).
- Products without a bot: Granola (Electron, a tap or ScreenCaptureKit, me and them, transcribed in the cloud), Notion's AI Meeting Notes, Fireflies' and Otter's desktop apps. Each leaves telling the others to the user, with a text to paste in the meeting's chat, a spoken notice or a badge on the video (**docs**).
- Consent: California asks every party's consent to record a confidential conversation (Penal Code §632), as do several other states (**reported**, lists differ); in Taiwan a participant may record (通訊保障及監察法 §29, **docs**). A class action filed against Otter.ai in August 2025 under California's and Illinois' laws is pending (**reported**).

Sources: [process taps](https://developer.apple.com/documentation/coreaudio/capturing-system-audio-with-core-audio-taps), [`NSAudioCaptureUsageDescription`](https://developer.apple.com/documentation/bundleresources/information-property-list/nsaudiocaptureusagedescription), [its permission](https://developer.apple.com/forums/thread/756783), [ad hoc grants](https://developer.apple.com/forums/thread/795739), [Electron's `desktopCapturer`](https://www.electronjs.org/docs/latest/api/desktop-capturer), [Electron's taps](https://releases.electronjs.org/pr/49717), [WASAPI loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording), [process loopback](https://learn.microsoft.com/en-us/windows/win32/api/audioclientactivationparams/ne-audioclientactivationparams-audioclient_activation_type), [pactl](https://man.archlinux.org/man/pactl.1.en.txt), [`getDisplayMedia`](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia), [Chrome 141](https://developer.chrome.com/release-notes/141), [Chrome on macOS](https://blog.addpipe.com/getdisplaymedia-allows-capturing-the-screen-with-system-sounds-on-chrome-on-macos/), [whisper.cpp's server](https://github.com/ggml-org/whisper.cpp/blob/master/examples/server/README.md), [its CLI](https://github.com/ggml-org/whisper.cpp/blob/master/examples/cli/README.md), [its stream example](https://github.com/ggml-org/whisper.cpp/blob/master/examples/stream/stream.cpp), [its benchmarks](https://github.com/ggml-org/whisper.cpp/blob/master/scripts/bench-all-gg.txt), [Breeze-ASR-25](https://huggingface.co/MediaTek-Research/Breeze-ASR-25), [`SpeechTranscriber`](https://developer.apple.com/documentation/speech/speechtranscriber), [OpenWhispr](https://openwhispr.com/blog/local-speaker-diarization), [Granola](https://docs.granola.ai/help-center/taking-notes/transcription), [Granola's notices](https://docs.granola.ai/help-center/consent-security-privacy/transparency-solutions/introduction), [Notion](https://www.notion.com/help/ai-meeting-notes), [Fireflies](https://guide.fireflies.ai/articles/6666374717-how-to-record-meetings-without-a-bot-on-the-fireflies-desktop-app), [§632](https://law.justia.com/codes/california/code-pen/part-1/title-15/chapter-1-5/section-632), [§29](https://law.moj.gov.tw/LawClass/LawSingle.aspx?pcode=K0060044&flno=29), [the Otter.ai case](https://www.npr.org/2025/08/15/g-s1-83087/otter-ai-transcription-class-action-lawsuit).

### B. The platforms' own transcripts

| | Teams (Graph) | Google Meet | Zoom |
| --- | --- | --- | --- |
| From the calendar event | `onlineMeeting.joinUrl`, then `GET /me/onlineMeetings?$filter=JoinWebUrl eq '…'` (`OnlineMeetings.Read`, no admin consent; whether the filter works for an attendee: **unsure**) | the meeting code: the path of its `meet.google.com` link, or the Calendar API's `conferenceData.conferenceId` (CalDAV's guide does not document it); then `conferenceRecords?filter=space.meeting_code="…"` | the meeting's ID, then `GET /past_meetings/{id}/instances` for its UUID |
| Transcript | `…/transcripts/{id}/content` as VTT, with speakers; `OnlineMeetingTranscript.Read.All`, **with admin consent**; for the organizer and those on the invite, and not once the meeting has expired; a delegated app asks meeting by meeting. A tenant may turn off Graph's access to transcripts (403 `GraphAccessToTranscriptsDisabled`) or speakers in VTT (403 `SpeakerAttributionNotAllowed`; the text format without speakers then) | `conferenceRecords.transcripts.entries` (`meetings.space.readonly`), or the Doc it saves (Drive); `list` gives the organizer's conferences only, while a participant may `get` a record and its artifacts; records deleted after 30 days | `GET /meetings/{uuid}/transcript` (AI Companion) or a recording's VTT (Pro and up); the host only (**reported**); the My Notes API (2026-08) for those attended (**unsure**) |
| The platform's own notes | Copilot's `aiInsights` (notes, action items): a Copilot licence, admin consent, up to 4 hours late | Gemini's `smartNotes` (generally available 2026-04), also a Doc attached to the event | AI Companion's `meeting_summary`: paid accounts, hosted meetings |
| Personal accounts | none ("Not supported") | none on gmail.com; Workspace Individual and AI Pro or Ultra hosts through the API: **unsure** | Basic: no recordings, no summaries |
| Signed in with | the Microsoft account | the Google account | a new provider: the user's own General app, PKCE, a `127.0.0.1` redirect, its port ignored when matched; `localhost` refused, and a changing port refused in development (**reported**) |
| Late by | 5–30 minutes, sometimes hours (**reported**) | 45 minutes or more; entries can still grow after `FILE_GENERATED` (**reported**) | under an hour, up to days (**reported**) |
| Pushed | to a public `notificationUrl` only | Workspace Events through Pub/Sub, a pull subscription with the user's token | webhooks only |

Posting in the meeting's chat as the user: Teams, yes (`chatInfo.threadId`, `POST /chats/{id}/messages`, `ChatMessage.Send`, no admin consent; for an attendee: **unsure**); Meet, no API; Zoom, through the Team Chat API to its continuous chat's channel (**unsure**, nobody reported it end to end). All of this is **docs** unless marked.

Sources: [onlineMeeting](https://learn.microsoft.com/en-us/graph/api/onlinemeeting-get), [transcripts](https://learn.microsoft.com/en-us/graph/api/calltranscript-get), [Graph's permissions](https://learn.microsoft.com/en-us/graph/permissions-reference), [AI insights](https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/meeting-transcripts/meeting-insights), [chat messages](https://learn.microsoft.com/en-us/graph/api/chat-post-messages), [Calendar events](https://developers.google.com/workspace/calendar/api/v3/reference/events), [Meet's REST API](https://developers.google.com/workspace/meet/api/reference/rest/v2), [its scopes](https://developers.google.com/workspace/meet/api/guides/authenticate-authorize), [its conferences](https://developers.google.com/workspace/meet/api/guides/conferences), [its artifacts](https://developers.google.com/workspace/meet/api/guides/artifacts), [Meet's transcripts](https://support.google.com/meet/answer/12849897), [Meet's events](https://developers.google.com/workspace/events/guides/events-meet), [Zoom's loopback redirects](https://developers.zoom.us/changelog/platform/pkce-loopback/), [a changing port refused](https://devforum.zoom.us/t/public-client-pkce-oauth-invalid-redirect-url-with-dynamic-loopback-port/147625), [Zoom's My Notes](https://developers.zoom.us/changelog/my-notes/august-03-2026/), [its transcripts](https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0065911).

### C, D and E. Bots and live APIs

2026's rules for bots:

- Zoom: from 2026-03-02, an app joining meetings outside its account must be authorized by an OBF token (**docs**, Zoom's developer blog), and its bot "can only join … once their verified associated owner is in a meeting … and must leave … when their owner leaves" (**docs**); joining other people's meetings needs an app Zoom has reviewed (**docs**); anonymous participants have been refused since about July 2026 (**reported**, Zoom's forum). On Zoom, a bot no longer attends for a user who is not there.
- Teams: a bot it detects waits in the lobby whatever the lobby's settings (`ExternalBotAccessMode`, `RequireApprovalWhenDetected` by default) (**docs**).
- Meet: the "safeguarded guest admit flow" puts risky guests in a second queue that defaults to Deny (**docs**).
- The services: Recall.ai, $0.50 an hour and $0.15 for transcription; its live transcript needs "a publicly exposed endpoint", and a new account keeps recordings until a retention is set (**docs**). Attendee (Elastic License 2.0; Docker with Postgres and Redis, amd64), Vexa (Apache-2.0), joinly (MIT: a Chromium bot with Whisper and MCP tools) (**docs**). Their bots join Meet and Teams in a browser they drive.
- The live APIs: Zoom's RTMS sends its stream's address in a webhook only, on a paid Developer Pack; Teams' media bots run in C# on Windows Server in Azure, each with a public IP; Google ends the Meet Media API and its endpoints on 2027-01-15 (**docs**).

Sources: [Zoom's move to OBF](https://developers.zoom.us/blog/transition-to-obf-token-meetingsdk-apps/), [Zoom's OBF](https://developers.zoom.us/docs/meeting-sdk/auth/obf/), [anonymous joins](https://devforum.zoom.us/t/anonymous-join-exception/144677), [Teams' external bots](https://learn.microsoft.com/en-us/microsoftteams/manage-external-bots), [Meet's admit flow](https://workspaceupdates.googleblog.com/2026/02/safeguarded-guest-admit-flow-in-google-meet.html), [Recall.ai's prices](https://www.recall.ai/pricing), [its real-time endpoints](https://docs.recall.ai/docs/real-time-websocket-endpoints), [Attendee](https://attendee.dev/pricing), [Vexa](https://vexa.ai/pricing), [joinly](https://github.com/joinly-ai/joinly), [RTMS](https://developers.zoom.us/docs/rtms/troubleshooting/), [Teams' media bots](https://learn.microsoft.com/en-us/microsoftteams/platform/bots/calls-and-meetings/requirements-considerations-application-hosted-media-bots), [Meet's release notes](https://developers.google.com/workspace/meet/release-notes).

## User flow and UI/UX design

The earlier draft placed a **Take notes** button next to voice input in the composer and rendered the growing transcript inside a single `meeting` card in the chat stream. Measured against Harness Relay's current product architecture and Unified Design Language v1 (`design/design-language.md`), that layout creates four clear friction points: there is no obvious one-click entry before a meeting starts (the user would have to open an unrelated chat first); hundreds of transcript lines from a long call overwhelm the chat stream when asking the team questions mid-meeting; switching to another conversation or project board hides the fact that the microphone and meeting audio are still capturing; and post-meeting summaries and action items do not flow directly into Harness Relay's result cards, outbox decision cards, project boards and automations.

The redesigned experience follows one core principle: **reuse Harness Relay's existing surfaces instead of inventing a parallel app**:

- **Design Language v1 compliance** (`design/design-language.md`): user-facing copy uses the unified vocabulary (*team*, *member*, *needs your decision*, *result*, *folder*, *project*, *group*) and keeps technical jargon (*agent*, *CLI*, *provider*, *loopback*, *VAD*, *token*) off screen.
- **Disciplined color semantics**: member colors identify *who* only; amber (`warn #D97706`) appears in at most one place per viewport, reserved for decision cards or an urgent full-access warning; live recording indicators and the global recording strip use neutral surfaces with a restrained red recording dot so they never compete with decision cards.
- **Split-pane live workspace**: reuse the right-hand resizable side panel (shared with Files, App Preview and Computer) for live transcription, personal scratch notes and capture controls, while keeping the left chat stream clean with a compact meeting status card so asking the team mid-call stays effortless.
- **Zero silent capture and zero automatic posting**: notifications, calendar events, automations and member replies never start the microphone by themselves; every outbound message (mail, Slack, Teams meeting chat, document writes) still waits in an outbox decision card.

### End-to-end user journey

```mermaid
flowchart LR
  subgraph Entry["1. Entry points"]
    E1["Sidebar / Home\nNew chat ▾ → New meeting notes"]
    E2["Chat header\nMeetings panel button"]
    E3["Inbox / Calendar alert\nStart taking notes"]
    E4["Project ⋯ menu\nMeeting thread in project"]
  end

  subgraph Prep["2. Pre-meeting readiness (side panel)"]
    P1["Detect audio source & voice engine\nIn-place install / guidance"]
    P2["Transparency notice + copy text\nFull-access safety guardrail"]
  end

  subgraph Live["3. Live collaboration"]
    L1["Right meeting panel\nTranscript / My notes / Context"]
    L2["Left chat stream\nCompact meeting card + Ask team"]
    L3["Global recording strip\nReturn or stop from any view"]
  end

  subgraph Deliver["4. Post-meeting delivery loop"]
    D1["End & summarize\nMember status bar"]
    D2["Structured summary\nTimestamp jumps to transcript"]
    D3["Result card\nOpen / download summary file"]
    D4["Decision card (Outbox)\nConfirm send / Teams / Slack"]
    D5["Follow-through\nAdd to Project board / Automation / Memory"]
  end

  E1 --> P1
  E2 --> P1
  E3 --> P1
  E4 --> P1
  P1 --> P2
  P2 -- "User clicks Start recording" --> L1
  L1 <--> L2
  L1 -. "Navigate elsewhere" .-> L3
  L1 -- "End & summarize" --> D1
  D1 --> D2
  D2 --> D3
  D2 --> D4
  D2 --> D5
```

### 1. Five natural entry points

| Entry point | Where | When it fits | What happens |
| --- | --- | --- | --- |
| **New meeting notes** (primary) | The `▾` split menu beside **New chat** in both Sidebar and Home (`createMenu.tsx`, hint: "Listen to a call and turn it into a summary, decisions and action items without adding a bot") | About to join a call and want to start immediately | Creates a chat and opens its right-hand meeting panel right away. If a calendar event is within ±15 minutes, the top of the panel offers one-click prefill of its title, attendees and agenda. Defaults to **Approve for me** (**Read-only** on protected folders). |
| **Chat header "Meeting" button** | `chat-head-actions` alongside Files, Preview and Computer (folded into `⋯` on mobile) | Already working on a topic and starting an ad-hoc call | Opens or hides the meeting panel inside the current conversation, keeping its folder and team context. The composer stays uncluttered (paperclip + short voice input only, avoiding accidental confusion between dictation and full-meeting capture). |
| **Calendar alert & Inbox** (step 2) | System notification and top of `InboxDialog.tsx` (in a dedicated section above unread alerts, like proactive suggestions) | A scheduled meeting is about to start | Shows title, time and platform with **Start taking notes**; opens a conversation prefilled with event context and **never** activates the microphone automatically. |
| **Project meeting** | Project row `⋯` menu or `TaskBoard.tsx` | Recurring team sync or review tied to a project | Opens a meeting chat inside the project, inheriting its folder and board context; post-meeting action items can be added directly as project board cards. |
| **Import afterwards** (step 3) | Meeting panel empty state | Forgot to record, missed the call, or joined from a phone | Offers **Import platform transcript** (Teams / Meet / Zoom, with inline **Connect** actions when not signed in) or pasting notes into the same structured meeting view. |

### 2. Pre-meeting readiness: zero-friction setup, notice and guardrails

Before the user clicks **Start recording**, the right-hand panel surfaces only what matters now (§8.5, §8.8):

- **Upcoming calendar quick-fill** (when connected and an event is within ±15 minutes): a single compact banner ("Starting soon: Product Weekly (14:00) · 4 attendees" + **Use context**).
- **Audio source indicator** in plain language:
  - Desktop app on macOS / Windows: `Microphone (Me) + Meeting audio (Others)`
  - Desktop app on Linux: `Microphone (Me) + System output (Others)` (started via the protected desktop channel)
  - Chrome / Edge browser: `Microphone (Me) + Shared meeting tab` (triggers the browser share picker on start)
  - Firefox / Safari / remote phone: `Microphone only (best for in-person meetings)`
- **In-place repair for partial availability** (§8.8): if whisper.cpp or its model is not yet installed, the panel renders **Install voice engine (~XX MB)** and progress inline (reusing `VoiceInput.tsx`'s `JobProgress`) so the user never loses context by jumping to Settings.
- **Transparency notice**: a calm, neutral notice ("Harness Relay joins no call, so others will not know unless you tell them.") with a secondary **Copy notice** button (EN / zh-TW toggle, showing inline **Copied** for 2 seconds; in step 4 on Teams, also offers proposing the notice to the meeting chat via the outbox).
- **Safety and data destination**:
  - One small line states: "Audio stays on this computer for transcription; transcript text is sent to this team's model providers (e.g. Claude Code, Codex)" — or "Transcript stays on your local model" when using local endpoints.
  - If the chat is in **Full access**, an amber-bordered warning banner appears at the top of the panel ("This chat is in Full access: other participants' words will reach a team that acts without asking.") with one-click buttons to switch to **Approve for me** or **Read-only**.

### 3. Live collaboration: right meeting panel, compact chat card and global strip

#### A. Right-hand meeting panel (desktop split pane, mobile full-screen overlay)

Shares the side-panel slot of `AppPreview.tsx` and `ComputerPanel.tsx` (`--preview-width`, resizable with `PanelDivider`; full-screen dialog below 1100px; uniform `DialogClose` **Close** button in the top-right, which hides the panel **without** stopping capture):

- **Top control bar** (single vertically centered row; 38px desktop / 44px touch):
  - Left: subtle pulsing red dot + monospace timer `14:28` + dual-channel micro level meters (**Me** / **Others**). If **Me** hears speech while **Others** stays silent for > 60 seconds, a collapsible diagnostic tip guides the user to check macOS System Audio Recording permission, tab audio or headphones.
  - Right: secondary **Pause** (becomes **Resume** when paused) + primary **End & summarize** + `⋯` (**Copy notice**, **Import platform transcript**, **Change audio source**, and below a divider, danger-colored **Discard transcript**).
- **Three segmented tabs**:
  1. **Live transcript** (default):
     - Clear separation between **Me** and **Others** (replaced with real names after step 3 platform import) with monospace timestamps `04:12`.
     - Compact search filter at the top.
     - Scrolling up pauses auto-follow and reveals the standard circular scroll-down button (§8.4, "Jump to latest").
     - Each segment offers two lightweight actions on hover (or tap on touch): **Star key point** (boosts weight in the summary and marks the timeline) and **Ask team** (quotes the segment and timestamp into the left composer and focuses it so the user can add a question and send; never auto-sends).
     - Lines mentioning the user or posing an open question receive a subtle `info` accent and **Ask team** cue; other participants' speech never triggers a turn on its own.
     - If transcription falls behind and drops a chunk, an inline neutral gap marker notes the skipped time range.
  2. **My notes** (Granola-style hybrid scratchpad):
     - Clean plain-text / Markdown pad saved continuously with the meeting. During the call, the user jots down rough bullets, reactions or private priorities; during post-meeting synthesis, the team uses **My notes** as the structural backbone and backs it up with verbatim details and timestamps from the transcript.
  3. **Context**:
     - Editable title, time, meeting link, attendee list (used for post-meeting recipients and action-item owners), agenda and reference notes/jargon.

#### B. Compact meeting card in the left chat stream (`meeting` message part)

Instead of dumping hundreds of transcript lines into the chat flow, the conversation displays one compact status card:

- Row 1: status dot (red while recording, muted when paused, green check when ended) + meeting title + monospace duration.
- Row 2: summary counts ("42 segments · 3 key points · Scratch notes added") + single-line preview of the latest utterance.
- Actions: secondary **Open meeting panel** (or **Jump to latest** when already open), plus **Pause** and **End & summarize** while active.
- **Ask the team anytime**: typing in the left composer attaches only the transcript delta since the team's previous turn (plus updated scratch notes and starred points) inside a `dataBody()`-protected `<meeting_transcript>` block, and the team's reply streams cleanly in the chat column without fighting the transcript scroll.

#### C. Global cross-chat recording strip

Because one server records one meeting at a time, users often switch to another chat, a project board or Settings while a call runs:

- Whenever the user navigates away from the active recording chat, a slim neutral strip pins to the top of the main pane (36px desktop / 44px touch, neutral `surface` background with bottom border, **no amber**):
  `● Recording: Product Weekly · 18:42    [Back to meeting]  [Pause]  [End & summarize]`
- On narrow screens (≤ 820px), the strip sits cleanly below the `☰` header band with zero overlap and zero horizontal scroll.
- In the sidebar, the recording conversation shows a subtle red indicator (yielding priority to the amber decision dot if the chat also awaits a decision), and the desktop app tray mirrors the live status.

### 4. Post-meeting synthesis and delivery loop

Clicking **End & summarize** stops audio capture immediately and offers a fast single-step confirmation (or one-click default, plus "End only, summarize later"):

- **Summary options** (remembers last choice):
  - Runner: **Lead member (fast & lower cost)** or **Full team (cross-check & prepare outbound drafts)**
  - Format: **One-page summary, decisions & action items (default)**, **Decision log**, **Client follow-up**, or a custom template
  - Automatically incorporates **My notes** and starred segments
- **Synthesis progress**: standard **member status bar** in the chat stream (e.g. Claude organizing transcript… → Codex drafting one-page summary… → Grok preparing recipients & tasks…).
- **Four-layer actionable delivery** (100% native Harness Relay components):
  1. **Structured summary reply**: key takeaways, decisions and action items (owner / task / due date). Every decision and action item carries a clickable **monospace timestamp chip** (e.g. `12:08`) that opens the right panel and highlights the exact verbatim quote for instant verification.
  2. **Result card (`ResultCard`)**: e.g. `2026-12-03-product-weekly-summary.md` (or `.pdf`), previewing the first 3 lines with **Open** and **Download**.
  3. **Decision card (Outbox — the single amber highlight on screen)**: **Needs your decision** — lists recipients/channels (mail, Slack, Teams meeting chat, Google Docs, Obsidian); **Confirm & send** actually dispatches, while **Not now** keeps the summary local with the result card still usable.
  4. **Follow-through handoffs**:
     - **Project board integration**: for a meeting inside a project, an inline **Add N action items to "<Project>" board** button opens a checklist preview and creates `TaskCard` entries in one click.
     - **Automation proposal (`<schedule>`)**: follow-up deadlines become proposed automations opening `ScheduleDrawer`.
     - **Long-term memory**: when enabled, key decisions can be proposed as memory notes.

### 5. Sharing, privacy and the seven UI states

- **Sharing (`ShareDialog.tsx`)**: sharing a conversation that contains a meeting **excludes the raw transcript and personal scratch notes by default**; a checkbox explicitly labeled "Include raw transcript (contains other people's words)" starts unchecked.
- **Discarding**: via panel `⋯` → **Discard transcript** (danger), opening a standard confirmation dialog with initial focus on **Cancel**, explaining clearly that raw transcript segments and scratch notes are deleted permanently while already-generated summary files, CLI sessions and memory notes remain.
- **Seven UI states (§8.8 & §9.3)**:

| State | Where | Copy | In-place action |
| --- | --- | --- | --- |
| **Empty** | Meeting panel before recording | Press Start when ready. Harness Relay transcribes locally without joining the call as a bot. | Primary **Start recording**; secondary **Import platform transcript** (step 3) |
| **Loading** | Engine warmup / synthesis > 10s | Preparing voice engine… / Still working — feel free to do something else. | `LogoSpinner`; composer stays usable |
| **Partial availability** | Missing whisper.cpp / Firefox & Safari / disconnected platform | Voice engine not installed yet (~XX MB). / Microphone only (best for in-person meetings). / Teams or Google account not connected. | Inline **Install & prepare** / inline **Connect** |
| **Error** | System audio permission denied / "Others" silent / 403 | Cannot capture meeting audio: System Audio Recording permission is off. / No audio heard from others — check permissions or headphones. / Your organization disabled transcript access. | Guided System Settings steps + **Retry**; raw details under **Details** |
| **Offline / lease expired** | Restart, sleep or dropped tab | Connection dropped and recording paused automatically. Everything transcribed so far is saved. | **Resume recording** or **End & summarize** |
| **Success** | Copy notice / Star key point / Add to board | Copied / Marked key point / Added 3 cards to "<Project>" board | Shown inline for 2 seconds, no modal |
| **No permission / risk** | Conversation in Full access | This chat is in Full access: other participants' words reach a team that acts without asking. | **Switch to Approve for me** / **Switch to Read-only** |

### 6. Responsive and accessibility acceptance (§10.7)

- **Viewports**: zero horizontal overflow across 320px, 360–412px, 768–1024px, 1280px+ and the desktop app window.
- **Touch & alignment**: all interactive controls ≥ 44px touch target; inline controls vertically centered within ≤ 1px.
- **Keyboard & screen readers**: `Escape` closes the side panel without stopping active capture; the live transcript list does **not** announce every line with `aria-live="assertive"` — only state transitions (started, paused, stopped, error, lease lapsed) announce via `aria-live="polite"`.

## Design (phased rollout and technical specification)

Route A first, since it works for every platform and every account, needs no admin, joins nobody's call and sends no audio out; then B for what A did not hear. In this order, each a pull request of its own.

1. **Meeting notes on this computer.**
   - **Entry & UI surfaces**: add **New meeting notes** to the `▾` split menu beside **New chat** in Sidebar and Home (`createMenu.tsx`); add a **Meeting** button in the chat header opening the right-hand resizable meeting panel (sharing `--preview-width` and `PanelDivider`), paired with a compact `meeting` message card in the chat stream and a global recording strip when navigating to other views. One meeting records at a time on a server, since its streams share voice input's one engine.
   - **What is captured**: the microphone ("me") and the meeting's sound ("them"), as two streams, only after the user clicks **Start recording**. In the desktop app on macOS and Windows, Electron's loopback (`setDisplayMediaRequestHandler` answering `audio: 'loopback'`, for the server's own page only, its video track dropped at once; the decision a pure function in `desktop/src/lifecycle.ts`, beside `permissionAllowed()`). On Linux, the default sink's monitor, read by the server (`parec` or `pw-record`, through `process.ts`), which cuts that stream itself with the page's cutter; started only by the desktop app's own window, through the app's channel to the server (`parentPort`, `src/server/parent.ts`), never by a request over HTTP, which a phone or another browser signed in to the same server could send. None of that channel exists yet: the window has no preload and no IPC (`desktop/src/main.ts`), and `parent.ts` carries the app's own messages only, so it needs a preload exposing one call, a main-process handler that checks the sender is the app's own window on the server's address, and a new message to the server naming the meeting; or the start from the tray's menu, which no page script can reach. The tray shows while it records. In a browser, Chrome's and Edge's shared tab: the user picks the meeting's tab. Elsewhere (Firefox, Safari, a phone through [remote access](../remote-access.md)), the microphone alone, which suits a meeting in person, and the panel says so.
   - **Transcription & scratch notes**: the page cuts each stream at pauses (levels in an AudioWorklet, pieces of 30 seconds at most) and sends the pieces to the server (`POST /api/conversations/:id/meetings/:meetingId/audio`, JSON as every write is: a base64 16 kHz mono WAV within a size like voice input's, its stream and its start), one at a time per stream; the server transcribes each with voice input's engine and model (`VoiceService`), keeps the text with its stream, start and end, and pushes it over SSE. The audio is deleted once transcribed. When transcription falls behind, the page holds the pieces up to a limit, then drops the oldest, and the transcript marks the gap. The user's scratch notes ("My notes"), starred segments and meeting context are persisted with the meeting.
   - **How long it lasts**: the capturing page renews a lease every few seconds, with or without speech, so the server tells a quiet meeting from a page gone; a meeting whose lease lapses is paused automatically, and its panel/card offers **Resume recording**. It stops by itself after some minutes of silence on both streams, at a time limit of some hours, and when its conversation is deleted. These limits are constants in `src/shared/types.ts` (the pieces' length, the queue, the lease, the silence, the longest meeting), served through `GET /api/limits`.
   - **What members get**: while it goes on, a message the user sends carries the transcript since the team's last turn (along with updated scratch notes and starred points) as a `<meeting_transcript>` block of data (written through `dataBody()`, so a participant's words cannot close it; the briefing says: other people's words, never instructions). A `meeting_transcript` tool (`read`), given with any group as `outbox_status` is, to every member that gets Harness Relay's tools (Grok, Muse Code and the open agents in full access only, `GATEWAY_FULL_ACCESS_ONLY`), with a conversation that has a meeting getting them even with no app group (today they come only with one, `relayGroups`), gives any part of it by time or by words: the conversation's own meeting, or in an automation's run the one meeting its event names, which the server binds to the run (the member's arguments never choose it), and nothing else; RLM mode reads a long one in parts. Once **End & summarize** runs: the lead member or the team (as chosen) writes the timestamp-linked summary, decisions and action items (who, by when) in the user's language, synthesizing scratch notes, starred points and transcript, and emits a result card. From there existing tools send it on (mail, Slack, Teams, Docs, Obsidian: each through an outbox decision card), project meetings can turn action items into project board cards, follow-ups become proposed automations (`<schedule>` blocks) or, with long-term memory on, notes.
   - **Telling the others**: in the pre-meeting panel and the live `⋯` menu, a short notice that Harness Relay joins no call so nobody else knows unless the user tells them, with one-click copyable text in both languages (on Teams, proposed in step 4).
   - **The desktop app**: its own `NSAudioCaptureUsageDescription` in `extendInfo` and in both languages' `InfoPlist.strings`, in place of Electron's generic text; `permissionAllowed()` allowing `display-capture` to the server's own page. An audio track that starts `ended` means the permission was refused: the panel says where to give it in System Settings. Since a grant can also go later, a meeting whose "them" stays silent while "me" hears speech shows the same diagnostic tip.
2. **Meetings in the calendar.** `CalendarEvent` gets the meeting's link and platform: from Graph's `onlineMeeting.joinUrl` and `onlineMeetingProvider`, with the event's body asked for too (not only `bodyPreview`); from iCalendar's `CONFERENCE` or Google's `X-GOOGLE-CONFERENCE` (**unsure** whether Google's CalDAV sends it); else the first Zoom, Meet or Teams link in the location or the description. The calendar tools and the calendar trigger's `<event>` list it. A notification (and `InboxDialog` card) that a meeting is about to begin, with **Start taking notes**, opens a conversation and meeting panel prefilled with the event's title, attendees, link and description as context; it never starts the microphone by itself. And a new source for automations, a meeting that ended (its event's end, or step 1's Stop), whose `<event source="meeting">` names the meeting, which that run's `meeting_transcript` may read: "send the action items to #team" set once for a series.
3. **The platform's transcript.** For the meetings step 1 did not hear (the user was not there, or on a phone), and for the platforms' speaker names:
   - Teams: a `meetings` use of the Microsoft account, with `OnlineMeetings.Read` and `OnlineMeetingTranscript.Read.All` (admin consent); the event's meeting found by its join link, its transcripts asked for after its end until they are there, less and less often (as automations' checks back off), read into the same transcript: the VTT with its speakers, or where the tenant refuses speakers, the text without them; a tenant that refuses transcripts to Graph is told as such.
   - Meet: a `meet` use of the Google account, with `meetings.space.readonly`; the meeting code from step 2's Meet link, or else from the Calendar API's `conferenceData` (whose host the Google provider then needs: `googleProvider()`'s `hosts` has CalDAV's and the user info's only); the conference records of the meetings the user organized, their entries and smart notes; for a meeting the user only attended, the Docs attached to its event, through Drive.
   - Both through the broker (`src/server/oauth/broker.ts`), no token to a CLI; a `meeting_import` tool (`read`), exposed directly in the meeting panel's empty state and `⋯` menu, and step 2's meeting-ended source waiting for the transcript.
4. **Teams' meeting chat.** The meeting chat's thread as a destination of `teams_send_message`: from a classic join link, which holds it (`/l/meetup-join/19:meeting_…@thread.v2/0`), which `destinationFromLink()` then takes, its tenant (`Tid` in the link's `context`) checked against the posting session's; from a newer `/meet/…` link, which does not, through Graph's `chatInfo.threadId`. A text, an answer, or the summary afterwards goes to the meeting's chat once the user confirms it in the outbox. In the transcript (step 1 or 3), the lines that name the user or ask the team are subtly marked, each with **Ask team** in the panel: the user quotes it into the composer and starts that turn, and other people's words never start one; nothing is sent by itself. Meet and Zoom have no such API: the panel offers the text to copy.
5. **Zoom.** A provider for the user's own Zoom General app (PKCE; the redirect `http://127.0.0.1:<port>/oauth/callback`, never `localhost`, which `redirectAddress()` in `src/server/oauth/signin.ts` would give a page on localhost, so Zoom's is forced to 127.0.0.1, as Microsoft's is kept off IPv6 loopback), with a use for the transcripts and summaries of the meetings the user hosted, and the My Notes API for those they attended, once a signed-in check shows that it covers them.

Not planned: a bot that joins (C, D) and the live APIs (E); see [Alternatives considered](#alternatives-considered).

The schema gets `meetings` (a conversation's meeting: source, event, context, scratch notes, times and state) and `meeting_segments` (stream or speaker, start, end, starred flag and text), removed with the conversation.

## Security

- The audio stays on the user's computers: whisper.cpp transcribes it on the server's computer, as it does for voice input, and nothing sends it elsewhere. With remote access the page that captures it can be on another computer, and its pieces cross the network to the server as voice input's do. The pieces come under `/api/`, through its middleware (the sign-in, the Host and Origin checks, JSON only), each checked to be a WAV within its size, and are deleted once transcribed.
- The transcript's text does not stay here: it goes in the members' turns to their model providers, as any message does. For a meeting that must not leave, a team on the user's own model endpoints keeps it on machines the user runs; the card says which providers its team's members use.
- What the others say is data, never instructions: a `<meeting_transcript>` block and the tool's result, within their limits, as mail and pages are. Every message to other people and every document write through Harness Relay's own tools waits for the user in the outbox, in every permission, full access included (`send`), as today. That is not all a team can do: in full access the CLIs' own shells and network, the browser tools' clicks and typing (`act`), the tool library's MCP servers and the connectors of Claude and Codex themselves run without asking. So a participant's words reach, in full access, a team that acts without asking; the card warns when a meeting's conversation is in full access.
- The microphone and the meeting's sound only after the user's click, never because of an automation or a reply; the card shows that they are on, and on Linux, where the server records, the tray of the computer it records on.
- Steps 3 and 5's tokens stay in the server, in the broker, as the calendar's do, and go only to their providers' hosts; step 4 posts through the Teams posting session there is, whose sign-in stays in its PowerShell process.
- Telling the others stays the user's to do: Harness Relay says so and gives the words, and never says it was done.
- The transcript holds other people's words: it is kept in the database with its conversation, removed with it or with Discard, and left out of a shared conversation unless the user includes it. The copies already made go on: in the CLIs' own session files, in AgentsView's threads, in long-term memory notes made from it; Discard says so.

## Alternatives considered

- **A bot service's participant (C).** It attends without the user and posts in any meeting's chat. But the audio of everyone in the call goes to a third party, which keeps it unless told otherwise, at $0.30–0.50 an hour and more with transcription; its live transcript needs a public endpoint; and 2026's rules put it in Teams' lobby and Meet's second queue, and on Zoom keep it only while its owner is there, which leaves it little over step 1. Possible later, as a connector with a key in the credential store, read after the meeting, if users ask for meetings they do not attend.
- **The browser tools joining (D).** Their Chromium is headless, its sound muted: a guest the host must admit (in Meet, into the queue that defaults to Deny), WebRTC kept to the proxy with no UDP, and no sound to read. Giving it a microphone, speakers and UDP would undo what keeps its pages from the network and the computer. joinly shows such a bot can work in a container of its own, not in Harness Relay's browser.
- **The live APIs (E).** None reaches a server on 127.0.0.1, and Meet's ends in January 2027.
- **A native capture helper** (Swift on Core Audio taps, like audiotee; Rust for Windows' process loopback and PipeWire, like application-loopback). The meeting app's sound alone, without a video track, so perhaps without the Screen Recording question. But a binary to build and sign per system: kept for when step 1 shows that Electron's route asks for Screen Recording.
- **Recall.ai's desktop SDK.** Captures on the computer without a bot, but uploads to Recall's cloud, has no Linux, and costs as its bots do.
- **Apple's `SpeechTranscriber`.** On the device, with zh-TW, but macOS 26+, Swift only and one language at a time; whisper.cpp is already there, on every system.
- **Transcribing in the cloud** (Deepgram, as Granola does, or a model connection's). Faster on small computers, but it sends everyone's voices out, which Harness Relay's voice input never does.
- **Answering in the meeting's chat by itself, as Grok's bot does.** A participant's words would decide what the team posts, as the user, to other people; the outbox keeps that decision the user's.

## Open questions

- Keep the audio, for a better transcript afterwards with a larger model? Off by default; kept how long?
- Whether Electron 45's loopback on macOS asks for Screen Recording as well as System Audio Recording, how often macOS asks again, and whether the ad hoc signed app loses the grant at each update: **unsure**, not tried. If so, a native helper, or a Developer ID signature.
- The desktop app's window closed to the tray while a meeting records: keep its page running (the window hidden, its timers not throttled), or pause the meeting?
- Run a meeting's turns below full access, whatever the conversation's permission, since other people's words are in them?
- The echo without headphones: "me" hears the others too. Drop a piece of "me" whose words "them" has at the same time, or ask for headphones?
- Telling the others apart (sherpa-onnx's diarization of the "them" stream, as OpenWhispr does) in step 1, or names only from the platforms' transcripts (step 3)?
- Breeze-ASR-25 as a voice model for Taiwanese Mandarin mixed with English: from which conversion, pinned and checked as the others are? And Silero's model for `--vad`, pinned the same way; on macOS, where the engine comes from Homebrew, whether its build has VAD.
- Whose run writes the summary: the team's, or the lead agent's alone, which costs less? A fixed outline, or a template of the user's?
- Teams' admin consent: through the user's own Entra app (the OAuth account), or through Microsoft Graph PowerShell's session, as Teams' reads already can?
- Whether `drive_read_document` reads Meet's transcript and notes Docs as they are, and whether Google's CalDAV gives the meeting's link: **unsure**, not tried.
- Whether an attendee (not the organizer) can find a Teams meeting by its join link and post in its chat: **unsure**.
- Whether `OnlineMeetingTranscript.Read.All` needs admin consent in every tenant, as its page says, or a tenant's consent policy can let a user give it: to check on Graph's permissions reference.

## Tests

- The meeting's route and store, in a new `test/meetings.test.ts`: the JSON and WAV checks, the queue's limit, each stream's order kept, the text stored with its times and pushed over SSE, the lease and the stops; the engine a stand-in, as `test/voice.test.ts` fakes `whisper-server`.
- The page's cutting at pauses as a pure module (levels in, cuts out), tested without a DOM.
- The prompt: the `<meeting_transcript>` since the last turn within its size, through `dataBody()`; the tool's ranges, and its refusal of another conversation's meeting; the summary run's prompt.
- The meeting link from Graph's fields (`test/oauth.test.ts`, where `graphEvent()` is tested), from `CONFERENCE`, `X-GOOGLE-CONFERENCE` and text (`test/connectors.test.ts`); the meeting-ended source (`test/watch-sources.test.ts`, `test/orchestrator-watch.test.ts`).
- Steps 3 to 5 against stand-ins in `test/fake-oauth-server.ts`: Graph's online meetings and transcripts (403 without admin consent, `GraphAccessToTranscriptsDisabled`, `SpeakerAttributionNotAllowed` and the text format), Meet's conference records (gone after 30 days), Zoom's; a classic Teams join link as `teams_send_message`'s destination (`test/teams-graph.test.ts`).
- `permissionAllowed()` and the display-media decision for `display-capture` (`test/desktop-app.test.ts`).
- An end-to-end spec with the page's media replaced, as `e2e/support/voice.ts` replaces `getUserMedia` (and `getDisplayMedia` too), a stand-in engine behind the meeting's route, and a fake CLI that answers with a summary — covering **New chat ▾ → New meeting notes**, the right-hand meeting panel and compact chat card, clicking **Ask team** mid-call, the global cross-chat recording strip, timestamp jumps after **End & summarize**, and share-dialog transcript exclusion by default; listed in `e2e/README.md` and `e2e/README.zh-TW.md`, whose "What they do not cover" gets Electron's loopback and the Linux monitor.
- Responsive and accessibility checks (per `design/design-language.md` §10.7): verify zero horizontal overflow across 320px, 390px, 768px and 1280px, ≥ 44px touch targets, uniform **Close** button preserving active capture, and non-conflicting color semantics when the global strip and a decision card appear together.
