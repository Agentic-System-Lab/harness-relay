// Browser/DOM orchestration for Project Sharing (multi-file secret gist):
// renders each selected task conversation off-screen through `MessageItem` + `sharePage()`,
// extracts unified cross-task file links, builds the project hub `index.html` with static SVG map,
// Kanban board, cross-task messages, active ledger, brief, and 1200×630 OG card.

import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import {
  PROJECT_BRIEF_FILENAME,
  SHARE_FILE_URL_MAX,
  SHARE_MAX_BYTES,
  isBuiltinProvider,
  isFolderAttachment,
  providerLabel,
  type Conversation,
  type ConversationSummary,
  type ProjectLedgerEntry,
  type ProjectShareFileRef,
  type ProjectSharePageInput,
  type ProjectShareSections,
  type ProviderStatus,
  type ShareFileRef,
  type SideFollowUpThread,
  type TaskBoard,
  type WhiteboardView,
} from '../shared/types';
import { fileLinkCount } from '../shared/share';
import { BoardIcon, LinkIcon } from './components/icons';
import { Logo } from './components/Logo';
import { MemberIdentity, MemberProfileProvider, useLookupMemberProfile, type MemberProfileTarget } from './components/MemberAvatar';
import { MessageItem } from './components/MessageItem';
import { I18nProvider, type Messages } from './i18n';
import { markdownSettled } from './markdownGate';
import {
  projectShareAgents,
  projectShareFileKey,
  projectShareSummary,
  projectTaskFileMap,
  projectTaskNavBar,
  renderProjectHubHtml,
} from './projectShare';
import { drawShareCard } from './shareCard';
import { byteLength, fileRefKey, shareDocument } from './share';
import { ShareTooLargeError, appCss, linkedFiles, renderStaticMarkdown, sharePage, svgOf } from './sharePage';
import { modelSummary, providerColor } from './util';

export interface BuiltProjectShare {
  indexHtml: string;
  pages: ProjectSharePageInput[];
  shrunk: boolean;
  dropped: number;
}

const noop = () => {};
const noopAsync = async () => {};

/** Off-screen read-only chat tree matching `ChatView`'s DOM structure expected by `sharePage()`. */
function OffscreenTaskChat({ conv, providers, t }: { conv: Conversation; providers?: readonly ProviderStatus[]; t: Messages }) {
  const mentionNames = conv.agents.map((a) => a.name);
  const sideFollowUpsByMsg = new Map<string, SideFollowUpThread[]>();
  for (const th of conv.sideFollowUps ?? []) {
    const list = sideFollowUpsByMsg.get(th.messageId) ?? [];
    list.push(th);
    sideFollowUpsByMsg.set(th.messageId, list);
  }
  return (
    <div className="chat">
      <header className="chat-head">
        <div className="chat-head-top">
          <div className="chat-title-wrap">
            <span className="chat-title">{conv.title}</span>
          </div>
        </div>
        <div className="chat-head-sub">
          <div className="team-chips">
            {conv.agents.map((a) => (
              <span key={a.id} className="team-chip" style={{ ['--accent' as string]: providerColor(a.provider) }}>
                <MemberIdentity
                  target={{
                    provider: a.provider,
                    name: a.name,
                    role: a.role,
                    modelSummary: modelSummary(a, t) || undefined,
                    providers,
                  }}
                  size="sm"
                  as="span"
                  className="team-chip-identity"
                />
              </span>
            ))}
          </div>
        </div>
      </header>
      <div className="messages">
        <div className="messages-inner">
          {conv.messages.map((m) => (
            <MessageItem
              key={m.id}
              msg={m}
              convId={conv.id}
              cwd={conv.settings.cwd}
              permission={conv.settings.permission}
              agents={conv.agents}
              mentionNames={mentionNames}
              showRound={conv.settings.mode !== 'relay' && conv.settings.rounds > 1}
              running={false}
              onDiff={noop}
              onApply={noopAsync}
              onConfirmPlan={noopAsync}
              onDeclinePlan={noopAsync}
              onSavePlan={noopAsync}
              onAdjustTeam={noop}
              onApproval={undefined}
              sideFollowUps={sideFollowUpsByMsg.get(m.id)}
              leadReview={m.plan || m.review ? Boolean(conv.settings.leadReview) : undefined}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function ProfileCapture({ onCapture }: { onCapture: (lookup: (id: string) => MemberProfileTarget | undefined) => void }) {
  onCapture(useLookupMemberProfile());
  return null;
}

/**
 * Mounts `conv` into an isolated off-screen DOM node, waits for Markdown workers to settle,
 * runs `fn(chatEl, lookupProfile)` against the rendered `.chat` root, and unmounts cleanly.
 */
async function withOffscreenTaskChat<T>(
  conv: Conversation,
  o: { providers?: readonly ProviderStatus[]; t: Messages },
  fn: (chatEl: HTMLElement, lookupProfile: (id: string) => MemberProfileTarget | undefined) => Promise<T> | T,
): Promise<T> {
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.style.cssText = 'position:fixed;top:0;left:-100000px;width:960px;visibility:hidden;pointer-events:none;';
  document.body.append(host);
  const root = createRoot(host);
  let capturedLookup: (id: string) => MemberProfileTarget | undefined = () => undefined;
  try {
    flushSync(() => {
      root.render(
        <I18nProvider>
          <MemberProfileProvider signedIn={false} providers={o.providers as ProviderStatus[] | undefined}>
            <ProfileCapture onCapture={(l) => (capturedLookup = l)} />
            <OffscreenTaskChat conv={conv} providers={o.providers} t={o.t} />
          </MemberProfileProvider>
        </I18nProvider>,
      );
    });
    await markdownSettled();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    const chatEl = host.querySelector<HTMLElement>('.chat');
    if (!chatEl) throw new Error('Could not render off-screen task conversation');
    return await fn(chatEl, capturedLookup);
  } finally {
    root.unmount();
    host.remove();
  }
}

/**
 * Collects all linked files across the selected task conversations and project goal attachments
 * (excluding folders and `project-brief.md` when rendered inline), deduplicated in stable order.
 */
export async function collectProjectShareFiles(o: {
  board: TaskBoard;
  conversations: readonly Conversation[];
  includeGoalAttachments: boolean;
  hasBriefInline: boolean;
  providers?: readonly ProviderStatus[];
  t: Messages;
}): Promise<ProjectShareFileRef[]> {
  const seen = new Set<string>();
  const refs: ProjectShareFileRef[] = [];
  const push = (ref: ProjectShareFileRef) => {
    const key = projectShareFileKey(ref);
    if (seen.has(key)) return;
    seen.add(key);
    refs.push(ref);
  };
  if (o.includeGoalAttachments) {
    for (const att of o.board.goalAttachments ?? []) {
      if (isFolderAttachment(att)) continue;
      if (o.hasBriefInline && att.name === PROJECT_BRIEF_FILENAME) continue;
      push({ kind: 'goal', attachmentId: att.id, name: att.name });
    }
  }
  for (const conv of o.conversations) {
    if (!conv.messages.length) continue;
    const taskRefs = await withOffscreenTaskChat(conv, { providers: o.providers, t: o.t }, (chatEl) =>
      linkedFiles({ chat: chatEl, messages: conv.messages, convId: conv.id }),
    );
    for (const r of taskRefs) {
      push({ kind: 'reply', conversationId: conv.id, messageId: r.messageId, path: r.path });
    }
  }
  return refs;
}

/**
 * Builds the complete multi-page project share (`index.html` hub + one `task-<n>.html` per selected
 * task conversation), with unified file link placeholders pointing into `files`.
 */
export async function buildProjectShare(o: {
  board: TaskBoard;
  threads: readonly ConversationSummary[];
  selectedConversations: readonly Conversation[];
  allConversations?: Record<string, Conversation>;
  ledger: readonly ProjectLedgerEntry[];
  sections: ProjectShareSections;
  briefText?: string;
  whiteboard?: WhiteboardView | null;
  files: ProjectShareFileRef[];
  providers?: readonly ProviderStatus[];
  avatarsEnabled?: boolean;
  lookupProfile?: (id: string) => MemberProfileTarget | undefined;
  t: Messages;
  lang: string;
  onProgress?: (done: number, total: number) => void;
}): Promise<BuiltProjectShare> {
  const { board, threads, selectedConversations, sections, t, lang } = o;
  const taskFiles = projectTaskFileMap(selectedConversations.map((c) => c.id));
  const purposeById = new Map(board.threads.map((th) => [th.id, th.purpose]));

  // Map every chosen ProjectShareFileRef to its global index in `o.files`
  const fileIndexByKey = new Map<string, number>();
  o.files.forEach((ref, i) => fileIndexByKey.set(projectShareFileKey(ref), i));
  const goalFileIndices = new Map<string, number>();
  o.files.forEach((ref, i) => {
    if (ref.kind === 'goal') goalFileIndices.set(ref.attachmentId, i);
  });

  const pages: ProjectSharePageInput[] = [];
  let shrunk = false;
  let dropped = 0;
  const totalTasks = selectedConversations.length;

  for (let i = 0; i < totalTasks; i++) {
    const conv = selectedConversations[i]!;
    const file = taskFiles.get(conv.id)!;
    const prevFile = i > 0 ? taskFiles.get(selectedConversations[i - 1]!.id) : undefined;
    const nextFile = i + 1 < totalTasks ? taskFiles.get(selectedConversations[i + 1]!.id) : undefined;
    const projectNavHtml = projectTaskNavBar({
      projectName: board.name,
      index: i + 1,
      total: totalTasks,
      prevFile,
      nextFile,
      t,
    });
    const convReplyFiles: ShareFileRef[] = o.files
      .filter((r): r is Extract<ProjectShareFileRef, { kind: 'reply' }> => r.kind === 'reply' && r.conversationId === conv.id)
      .map((r) => ({ messageId: r.messageId, path: r.path }));
    const convFileIndex = (ref: ShareFileRef): number => fileIndexByKey.get(`reply\n${conv.id}\n${fileRefKey(ref)}`) ?? -1;

    const built = await withOffscreenTaskChat(conv, { providers: o.providers, t }, (chatEl, innerLookup) =>
      sharePage({
        chat: chatEl,
        messages: conv.messages,
        pause: conv.pause,
        agents: conv.agents,
        providers: o.providers,
        avatarsEnabled: o.avatarsEnabled,
        lookupProfile: (id) => innerLookup(id) ?? o.lookupProfile?.(id),
        sideFollowUps: conv.sideFollowUps,
        title: conv.title,
        t,
        lang,
        convId: conv.id,
        files: convReplyFiles,
        fileIndex: convFileIndex,
        projectNavHtml,
        taskPurpose: purposeById.get(conv.id),
        skipCard: true,
      }),
    );
    pages.push({ file, html: built.html });
    if (built.shrunk) shrunk = true;
    dropped += built.dropped;
    o.onProgress?.(i + 1, totalTasks);
  }

  // Render optional requirements brief Markdown cleanly to static HTML
  const briefHtml = sections.goal && o.briefText?.trim() ? renderStaticMarkdown(o.briefText.trim(), false, board.groupId) : undefined;

  const now = new Date();
  const sharedOn = t.share.page.sharedOn(new Intl.DateTimeFormat(lang, { dateStyle: 'long' }).format(now));
  const sharedDateTime = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(now);
  const messageCounts = new Map<string, number>();
  if (o.allConversations) {
    for (const [id, conv] of Object.entries(o.allConversations)) messageCounts.set(id, conv.messages.length);
  }
  for (const conv of selectedConversations) messageCounts.set(conv.id, conv.messages.length);
  const body = renderProjectHubHtml({
    board,
    threads,
    ledger: o.ledger,
    sections,
    taskFiles,
    messageCounts,
    goalFileIndices,
    briefHtml,
    whiteboard: o.whiteboard,
    boardIconSvg: svgOf(<BoardIcon size={14} />),
    logoSvg: svgOf(<Logo size={20} />),
    linkIconSvg: svgOf(<LinkIcon size={14} />),
    sharedOn,
    sharedDateTime,
    lang,
    t,
  });

  const css = appCss();
  const icon = document.querySelector('link[rel="icon"]')?.getAttribute('href') ?? undefined;
  const description = projectShareSummary({ board, threads, conversations: selectedConversations, t });
  const colours = getComputedStyle(document.documentElement);
  const drawn = drawShareCard({
    title: board.name,
    label: t.share.project.card,
    shared: sharedOn,
    agents: projectShareAgents(selectedConversations).map((p) => ({
      name: providerLabel(p),
      color: colours.getPropertyValue(isBuiltinProvider(p) ? `--${p}` : '--acp').trim() || '#71717a',
    })),
    lang,
    font: getComputedStyle(document.body).fontFamily || 'sans-serif',
  });

  const makeIndex = (withCard: boolean) =>
    shareDocument({
      kind: 'project',
      lang,
      title: board.name,
      css,
      body,
      icon,
      description,
      card: withCard ? drawn : undefined,
    });

  const room = fileLinkCount(body) * SHARE_FILE_URL_MAX;
  const withCard = makeIndex(Boolean(drawn));
  const indexHtml = byteLength(withCard) + room <= SHARE_MAX_BYTES ? withCard : makeIndex(false);
  const totalBytes = byteLength(indexHtml) + room;
  if (totalBytes > SHARE_MAX_BYTES) throw new ShareTooLargeError(totalBytes);

  return { indexHtml, pages, shrunk, dropped };
}
