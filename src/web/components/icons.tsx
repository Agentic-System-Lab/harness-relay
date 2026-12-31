// Small stroke icons (24×24 grid, currentColor).

function Svg({ size = 18, children }: { size?: number; children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function SettingsIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path
        d="m9.5 4 .6-2h3.8l.6 2 1.3.8 2.1-.5 1.9 3.3-1.5 1.6v1.6l1.5 1.6-1.9 3.3-2.1-.5-1.3.8-.6 2h-3.8l-.6-2-1.3-.8-2.1.5-1.9-3.3 1.5-1.6V9.2L4.2 7.6l1.9-3.3 2.1.5Z"
        transform="translate(0 2)"
      />
      <circle cx="12" cy="12" r="3" />
    </Svg>
  );
}

/** Three sliders: something's settings (Project settings). */
export function SlidersIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1" />
      <circle cx="15" cy="6" r="2" />
      <circle cx="9" cy="12" r="2" />
      <circle cx="17" cy="18" r="2" />
    </Svg>
  );
}

export function PhoneIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="6" y="2" width="12" height="20" rx="3" />
      <path d="M11 18h2" />
    </Svg>
  );
}

/** A window with a left panel: show / hide the sidebar. */
export function PanelIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16" />
    </Svg>
  );
}

/** Three lines: open the sidebar on a narrow screen. */
export function MenuIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Svg>
  );
}

export function PlusIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

/** Horizontal bar: zoom out. */
export function MinusIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M5 12h14" />
    </Svg>
  );
}

/** Four corners pointing out: expand a view to fill the screen. */
export function ExpandIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6" />
    </Svg>
  );
}

/** Four corner brackets around a frame: fit the whole map into view. */
export function FitViewIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M4 9V5a1 1 0 0 1 1-1h4M20 9V5a1 1 0 0 0-1-1h-4M4 15v4a1 1 0 0 0 1 1h4M20 15v4a1 1 0 0 1-1 1h-4" />
    </Svg>
  );
}

export function PencilIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Svg>
  );
}

/** An arrow down onto a tray: save a file. */
export function DownloadIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 4v11M7 10l5 5 5-5" />
      <path d="M5 20h14" />
    </Svg>
  );
}

/** An arrow pointing up: moving a sidebar item up in its list. */
export function ArrowUpIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 19V5M5 12l7-7 7 7" />
    </Svg>
  );
}

/** An arrow pointing down: to the end of the messages. */
export function ArrowDownIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 5v14M5 12l7 7 7-7" />
    </Svg>
  );
}

export function AppsIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </Svg>
  );
}

export function PaperclipIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="m21 11-8.6 8.6a5.3 5.3 0 0 1-7.5-7.5l8.6-8.6a3.5 3.5 0 0 1 5 5l-8.6 8.6a1.8 1.8 0 0 1-2.5-2.5L15.8 7.2" />
    </Svg>
  );
}

export function MicIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0" />
      <path d="M12 18v3" />
    </Svg>
  );
}

export function SearchIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Svg>
  );
}

/** A bin with its lid: delete. */
export function TrashIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </Svg>
  );
}

/**
 * An arrow that comes from the right and turns up, its tip at the top (Lucide's corner-left-up): out of this folder, to the one it is in (the Files panel's Up one
 * level). Not a plain ↑, which reads as Upload (an arrow on a bar) beside it, or as the message box's Send.
 */
export function ParentFolderIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="m14 9-5-5-5 5" />
      <path d="M20 20h-7a4 4 0 0 1-4-4V4" />
    </Svg>
  );
}

export function FolderIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.6l2 2.2h7.4A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z" />
    </Svg>
  );
}

/**
 * A pushpin: tilted, its point to the bottom right, to pin a conversation to the top of the sidebar;
 * upright once it is pinned (filled by CSS). Each is moved so that it looks centred, the head being
 * heavier than the point.
 */
export function PinIcon({ size, upright = false }: { size?: number; upright?: boolean }) {
  return (
    <Svg size={size}>
      <g transform={upright ? 'translate(0 0.75)' : 'translate(1.2 0.6) rotate(-45 12 12)'}>
        <path d="M8.5 3h7" />
        <path d="M10 3v6.2L6.5 13h11L14 9.2V3" />
        <path d="M12 13v8" />
      </g>
    </Svg>
  );
}

/** A secret an agent asks the user for: a key. */
export function KeyIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <circle cx="8" cy="15" r="4" />
      <path d="M10.9 12.1 19 4" />
      <path d="M16 7l2.5 2.5" />
      <path d="M13.5 9.5 16 12" />
    </Svg>
  );
}

/** A fixed command Harness Relay runs: a terminal's prompt. */
export function CommandIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="m7 10 3 2.5L7 15" />
      <path d="M12.5 15H17" />
    </Svg>
  );
}

/** Long-term memory: a bookmark, a note kept for later. */
export function MemoryIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M6.5 3.5h11v17l-5.5-3.8-5.5 3.8z" />
      <path d="M9.5 8h5" />
    </Svg>
  );
}

export function FolderPlusIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h3.6l2 2.2h7.4A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5Z" />
      <path d="M12 10.5v6M9 13.5h6" />
    </Svg>
  );
}

/** An arrow down and to the left, as on the Enter key: add what is typed. */
export function EnterIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M20 4v7a4 4 0 0 1-4 4H4" />
      <path d="m9 10-5 5 5 5" />
    </Svg>
  );
}

/** Points right; rotate it to point down (an expanded group). */
export function ChevronIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="m9 6 6 6-6 6" />
    </Svg>
  );
}

/** A diagonal arrow pointing up-right: navigate to a linked task, card, or chat. */
export function ArrowUpRightIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M7 17 17 7" />
      <path d="M7 7h10v10" />
    </Svg>
  );
}

/** A window with a play mark: the app preview. */
export function PreviewIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
      <path d="M3 9h18" />
      <path d="M10.5 12.2v4.6l3.8-2.3Z" />
    </Svg>
  );
}

/** A monitor on its stand: the chat's computer. */
export function ComputerIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="4" width="18" height="12.5" rx="2" />
      <path d="M9 20h6" />
      <path d="M12 16.5V20" />
    </Svg>
  );
}

/** A box with an arrow out of it: open in a new tab. */
export function ExternalIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M14 4h6v6" />
      <path d="m20 4-9 9" />
      <path d="M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" />
    </Svg>
  );
}

/** Two sheets: copy. */
export function CopyIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="9" y="9" width="12" height="12" rx="2.5" />
      <path d="M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5" />
    </Svg>
  );
}

/** Two arrows chasing round a circle: answer again. */
export function RetryIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M3.5 12a8.5 8.5 0 0 1 14.5-6L20.5 8.5" />
      <path d="M20.5 3.5v5h-5" />
      <path d="M20.5 12A8.5 8.5 0 0 1 6 18l-2.5-2.5" />
      <path d="M8.5 15.5h-5v5" />
    </Svg>
  );
}

/** A question in a speech bubble: ask this member about their reply. */
export function FollowUpIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M5.5 2.5h13a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H9l-5.5 4v-4.7a3 3 0 0 1-1-2.3v-10a3 3 0 0 1 3-3Z" />
      <path d="M9.6 7.7a2.5 2.5 0 0 1 4.9.6c0 1.9-2.5 2-2.5 3.9" />
      <circle cx="12" cy="15.2" r="1.1" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** A box with an arrow out of it: share. */
export function ShareIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 15V3" />
      <path d="m8 7 4-4 4 4" />
      <path d="M8 11H6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-2" />
    </Svg>
  );
}

/** Two chain links: a link to another page. */
export function LinkIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </Svg>
  );
}

export function CheckIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Svg>
  );
}

/** A list with a tick: steps for the user to take. */
export function StepsIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="m3.5 6.5 1.5 1.5 3-3" />
      <path d="M11 6.5h9.5M11 12h9.5M11 17.5h9.5" />
      <rect x="3.5" y="10" width="4" height="4" rx="1" />
      <rect x="3.5" y="15.5" width="4" height="4" rx="1" />
    </Svg>
  );
}

/** A board of three columns, the first with two cards: a task group and its board. */
export function BoardIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <path d="M9 4v16M15 4v16" />
      <path d="M5.5 8h1.5M5.5 11.5h1.5M11.5 8h1" />
    </Svg>
  );
}

/** Two people: the team. */
export function UsersIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8" />
      <path d="M18.5 14.3a6.5 6.5 0 0 1 3 5.7" />
    </Svg>
  );
}

/** A clock: a conversation's schedule. */
export function ClockIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Svg>
  );
}

/** A lightning bolt: an automation (what runs by itself, once something starts it). */
export function ZapIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" />
    </Svg>
  );
}

/** A line that forks: a conversation branched from another. */
export function BranchIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M6 3v12" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="6" r="3" />
      <path d="M18 9a9 9 0 0 1-9 9" />
    </Svg>
  );
}

/** Three dots: more actions (a chat's header on phones). */
export function MoreIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <circle cx="5" cy="12" r="1.25" fill="currentColor" />
      <circle cx="12" cy="12" r="1.25" fill="currentColor" />
      <circle cx="19" cy="12" r="1.25" fill="currentColor" />
    </Svg>
  );
}

/** A speech bubble with an exclamation mark: report a problem. */
export function ReportIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
      <path d="M12 7v3" />
      <path d="M12 13.5h.01" />
    </Svg>
  );
}

/** A bell: the notification inbox, beside the sidebar's collapse button. */
export function BellIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M6 9a6 6 0 0 1 12 0c0 4.5 1.5 6.5 2.5 7.5h-17C4.5 15.5 6 13.5 6 9z" />
      <path d="M10 20a2.2 2.2 0 0 0 4 0" />
    </Svg>
  );
}

/** A five-pointed star: star Harness Relay on GitHub. */
export function StarIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 3.1l2.4 6.2 6.6.4-5.1 4.2 1.7 6.4L12 16.7l-5.6 3.6 1.7-6.4-5.1-4.2 6.6-.4z" />
    </Svg>
  );
}

/** An envelope: send by email. */
export function MailIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="m3.5 6.5 8.5 6 8.5-6" />
    </Svg>
  );
}

/** Audio waveform bars: meeting notes & live transcription. */
export function MeetingIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M4 10v4" />
      <path d="M8 6v12" />
      <path d="M12 3v18" />
      <path d="M16 7v10" />
      <path d="M20 10v4" />
    </Svg>
  );
}

/** Two vertical bars: pause an added member without signing out or deleting it. */
export function PauseIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </Svg>
  );
}

/** Play triangle: resume a paused member. */
export function PlayIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <polygon points="7 5 19 12 7 19 7 5" />
    </Svg>
  );
}

/** Four-point sparkle: ask the lead member across the workspace. */
export function SparkleIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2L12 3z" />
    </Svg>
  );
}

/** Speaker with sound waves: listen / read aloud. */
export function SpeakerIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M11 5L6 9H3v6h3l5 4V5Z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 6a8.5 8.5 0 0 1 0 12" />
    </Svg>
  );
}

/** Rounded square: stop speaking. */
export function StopSquareIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** Previous speaker / item in playback queue. */
export function SkipBackIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M19 20L9 12l10-8v16Z" />
      <path d="M5 5v14" />
    </Svg>
  );
}

/** Next speaker / item in playback queue. */
export function SkipForwardIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M5 4l10 8-10 8V4Z" />
      <path d="M19 5v14" />
    </Svg>
  );
}

/** Hierarchical workflow whiteboard: connected blueprint nodes inside a canvas frame. */
export function WhiteboardIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <rect x="3" y="4" width="18" height="16" rx="2.5" />
      <rect x="6" y="7.5" width="4.5" height="3.5" rx="0.8" />
      <rect x="13.5" y="13" width="4.5" height="3.5" rx="0.8" />
      <path d="M10.5 9.25h2a1.5 1.5 0 0 1 1.5 1.5V13" />
    </Svg>
  );
}

/** Speech bubble with lines: anchored whiteboard comments. */
export function CommentBubbleIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z" />
    </Svg>
  );
}

/** Stacked layers: multi-level whiteboard page hierarchy. */
export function LayersIcon({ size }: { size?: number }) {
  return (
    <Svg size={size}>
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 12 12 17 22 12" />
      <polyline points="2 17 12 22 22 17" />
    </Svg>
  );
}
