import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { defaultProjectMessageSort } from '../../shared/projectAsk';
import { snippetAround } from '../../shared/search';
import { TASK_LIMITS, type ProjectMessageSort, type TaskMessage } from '../../shared/types';
import { api } from '../api';
import { useI18n, useT } from '../i18n';
import { scrollInContainer } from '../scroll';
import {
  LEAD_RECIPIENT,
  messageDays,
  messageParties,
  messageRows,
  NO_THREAD,
  USER_RECIPIENT,
  searchMessages,
  type MessageRow,
} from '../projectMessages';
import { Highlight } from './Highlight';
import { ArrowUpRightIcon } from './icons';
import { LogoSpinner } from './Logo';
import { ProjectAskAttachments } from './ProjectAskPanel';

interface Props {
  id: string;
  recent: TaskMessage[];
  pending: TaskMessage[];
  /** Board activity timestamp, used to refresh retained history when older Ask-the-Project threads update. */
  updatedAt?: number;
  titleOf: (threadId: string) => string | undefined;
  /** Currently open Ask-the-Project thread id in the right-hand side panel, if any. */
  openAskId?: string | null;
  /** Opens a persisted Ask-the-Project thread in the right-hand side panel. */
  onOpenAsk?: (askId: string) => void;
  /** Jump-to-message request from the Ask side panel ("Show in project messages"). */
  jumpMessage?: { id: string; seq: number } | null;
  children: ReactNode;
}

/** The board polls its recent messages. Load older filter options and matches when the preview reaches its limit. */
export function ProjectMessages({ id, recent, pending, updatedAt, titleOf, openAskId, onOpenAsk, jumpMessage, children }: Props) {
  const { lang, t } = useI18n();
  const k = t.taskGroup;
  const search = k.messageSearch;
  const [query, setQuery] = useState('');
  const [sender, setSender] = useState('');
  const [recipient, setRecipient] = useState('');
  const [sort, setSort] = useState<ProjectMessageSort>(() => defaultProjectMessageSort());
  const [selected, setSelected] = useState('');
  const [history, setHistory] = useState<TaskMessage[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const prefix = useId();
  const searchField = `${prefix}-search`;
  const resultId = (messageId: string) => `${prefix}-result-${messageId}`;
  const entryId = (messageId: string) => `${prefix}-entry-${messageId}`;
  const nextFocus = useRef('');
  const latestSeq = recent.reduce((max, m) => Math.max(max, m.seq), 0);
  const pendingIds = pending.map((m) => m.id).join(',');
  const askStatuses = recent
    .filter((m) => m.askId)
    .map((m) => `${m.askId}:${m.ask?.status ?? ''}:${m.ask?.turns ?? 0}`)
    .join(',');

  const needsHistory = recent.length >= TASK_LIMITS.messagesShown;

  useEffect(() => {
    if (!needsHistory) return;
    const controller = new AbortController();
    api.taskMessageHistory(id, controller.signal).then(
      (messages) => {
        if (!controller.signal.aborted) {
          setHistory(messages);
          setError('');
        }
      },
      (reason: Error) => {
        if (!controller.signal.aborted) setError(reason.message);
      },
    );
    return () => controller.abort();
  }, [id, needsHistory, latestSeq, pendingIds, askStatuses, updatedAt, retry]);

  // Jump from the right-hand Ask side panel ("Show in project messages") to the originating message row.
  const lastJumpSeq = useRef(0);
  useEffect(() => {
    if (!jumpMessage || jumpMessage.seq <= lastJumpSeq.current) return;
    lastJumpSeq.current = jumpMessage.seq;
    setQuery('');
    setSender('');
    setRecipient('');
    setSelected(jumpMessage.id);
    nextFocus.current = entryId(jumpMessage.id);
  }, [jumpMessage]);

  // Keep keyboard focus with the reader across search results and the chronological feed.
  // When jumping to an older message while full history is still loading, wait until history arrives.
  const historyLoading = needsHistory && history === null && !error;
  useLayoutEffect(() => {
    if (!nextFocus.current) return;
    const target = document.getElementById(nextFocus.current);
    if (!target && historyLoading) return;
    const resolved = target ?? document.getElementById(searchField);
    nextFocus.current = '';
    resolved?.focus({ preventScroll: true });
    scrollInContainer(resolved, { block: 'nearest' });
  });

  function showResults() {
    nextFocus.current = resultId(selected);
    setSelected('');
  }

  const formats = useMemo(
    () => ({
      day: new Intl.DateTimeFormat(lang, { dateStyle: 'long' }),
      clock: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }),
      stamp: new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }),
    }),
    [lang],
  );
  const phrase = query.trim();
  const terms = phrase ? [phrase] : [];
  const searching = Boolean(phrase || sender || recipient);
  const retained = needsHistory ? history : recent;
  const historyError = needsHistory && error;
  const rows = messageRows(retained ?? recent, titleOf, k, sort);
  const results = searching && !selected && retained ? searchMessages(rows, terms, sender, recipient) : [];
  const feed = !selected && needsHistory ? messageRows(recent, titleOf, k, sort) : rows;

  return (
    <section className="task-section project-messages" aria-labelledby={`${id}-messages`}>
      <div className="task-section-head">
        <h2 id={`${id}-messages`} tabIndex={-1}>
          {k.messages}
        </h2>
        <p className="muted small">{k.messagesHelp}</p>
      </div>
      <div className="task-message-search" role="search" aria-label={search.label}>
        <input
          id={searchField}
          type="search"
          maxLength={TASK_LIMITS.messageChars}
          value={query}
          aria-label={search.label}
          placeholder={search.placeholder}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected('');
          }}
        />
        <PartyFilter
          label={search.sender}
          any={search.anySender}
          special={k.fromUser}
          choices={messageParties(rows, 'from')}
          value={sender}
          change={(value) => {
            setSender(value);
            setSelected('');
          }}
        />
        <PartyFilter
          label={search.recipient}
          any={search.anyRecipient}
          special={k.toAll}
          choices={[{ id: LEAD_RECIPIENT, title: k.toLead }, { id: USER_RECIPIENT, title: k.toMe }, ...messageParties(rows, 'to')]}
          value={recipient}
          change={(value) => {
            setRecipient(value);
            setSelected('');
          }}
        />
        <label className="task-party-filter task-message-sort small">
          <span>{search.sort}</span>
          <select value={sort} onChange={(event) => setSort(event.target.value as ProjectMessageSort)}>
            <option value="newest">{search.orders.newest}</option>
            <option value="oldest">{search.orders.oldest}</option>
          </select>
        </label>
      </div>
      {historyError && (
        <div className="task-history-error">
          <span className="group-error" role="alert">
            {search.failed(error)}
          </span>
          <button
            type="button"
            className="ghost small-button"
            onClick={() => {
              setError('');
              setRetry(retry + 1);
            }}
          >
            {t.dialogs.retry}
          </button>
        </div>
      )}
      {searching && !selected ? (
        <>
          <p className="small muted task-search-status" role="status">
            {historyError ? '' : !retained ? t.common.loading : results.length ? search.count(results.length) : search.noResults}
          </p>
          {retained && !historyError && results.length > 0 && (
            <ol className="task-message-results">
              {results.map((row) => (
                <li key={row.message.id}>
                  <button
                    type="button"
                    className="task-message-result"
                    id={resultId(row.message.id)}
                    onClick={() => {
                      nextFocus.current = entryId(row.message.id);
                      setSelected(row.message.id);
                    }}
                  >
                    <span className="visually-hidden">{search.jump} </span>
                    <MessageHeading row={row} terms={terms} stamp={formats.stamp} />
                    <span className="task-message-snippet">
                      <Highlight
                        text={snippetAround(
                          row.message.text || row.message.ask?.attachments?.map((a) => a.name).join(', ') || '',
                          terms,
                          120,
                          true,
                        )}
                        terms={terms}
                      />
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </>
      ) : (
        <>
          {selected && !historyLoading && !rows.some((row) => row.message.id === selected) && (
            <div className="task-history-error">
              <span className="muted small" role="status">
                {search.expired}
              </span>
              <button type="button" className="ghost small-button" onClick={showResults}>
                {search.back}
              </button>
            </div>
          )}
          {feed.length ? (
            <div className="task-message-feed" role="group" aria-label={k.messages} tabIndex={0}>
              {messageDays(feed, formats.day).map((group, idx) => (
                <div className="task-message-day" key={`${group.day}-${idx}`}>
                  <h3>{group.day}</h3>
                  <ol className="task-messages">
                    {group.rows.map((row) => {
                      const { message } = row;
                      const chosen = message.id === selected;
                      return (
                        <li
                          key={message.id}
                          className={chosen ? 'task-message selected' : 'task-message'}
                          id={entryId(message.id)}
                          tabIndex={-1}
                        >
                          <MessageHeading row={row} terms={chosen ? terms : []} stamp={formats.stamp} clock={formats.clock} />
                          {message.handoff && (
                            <dl className="task-handoff-meta small">
                              {message.handoff.owner && (
                                <div className="task-handoff-item">
                                  <dt>{k.handoff.owner}</dt>
                                  <dd>{message.handoff.owner}</dd>
                                </div>
                              )}
                              {message.handoff.scope && (
                                <div className="task-handoff-item">
                                  <dt>{k.handoff.scope}</dt>
                                  <dd>{message.handoff.scope}</dd>
                                </div>
                              )}
                              {message.handoff.criteria && (
                                <div className="task-handoff-item">
                                  <dt>{k.handoff.criteria}</dt>
                                  <dd>{message.handoff.criteria}</dd>
                                </div>
                              )}
                              {message.handoff.risks && (
                                <div className="task-handoff-item">
                                  <dt>{k.handoff.risks}</dt>
                                  <dd>{message.handoff.risks}</dd>
                                </div>
                              )}
                              {message.handoff.artifact && (
                                <div className="task-handoff-item">
                                  <dt>{k.handoff.artifact}</dt>
                                  <dd>
                                    <code>{message.handoff.artifact}</code>{' '}
                                    <span
                                      className={`task-tag ${message.handoff.artifactVerified ? 'task-evidence-verified' : 'task-evidence-self-reported'}`}
                                    >
                                      {message.handoff.artifactVerified ? k.handoff.verified : k.handoff.selfReported}
                                    </span>
                                    {message.handoff.changedFiles !== undefined && (
                                      <span className="muted"> · {k.handoff.changedFiles(message.handoff.changedFiles)}</span>
                                    )}
                                  </dd>
                                </div>
                              )}
                            </dl>
                          )}
                          {message.toLead && message.askId && message.ask?.attachments?.length ? (
                            <div className="task-message-attachments">
                              <ProjectAskAttachments groupId={id} askId={message.askId} files={message.ask.attachments} />
                            </div>
                          ) : null}
                          {message.text && (
                            <p className="task-message-text">{chosen ? <Highlight text={message.text} terms={terms} /> : message.text}</p>
                          )}
                          {message.toLead && message.askId && onOpenAsk && (
                            <div className="task-message-ask-row">
                              {message.ask?.status === 'streaming' && (
                                <span className="task-message-ask-status muted small" role="status">
                                  <LogoSpinner size={13} />
                                  <span>{k.askProject.asking}</span>
                                </span>
                              )}
                              <button
                                type="button"
                                className={`link-button task-inline-link task-message-ask-link${openAskId === message.askId ? ' active' : ''}`}
                                aria-expanded={openAskId === message.askId}
                                onClick={() => onOpenAsk(message.askId!)}
                              >
                                <span className="task-link-text">
                                  {message.ask?.status === 'streaming' ? k.askProject.viewProgress : k.askProject.viewAnswer}
                                </span>
                                {(message.ask?.turns ?? 1) > 1 && (
                                  <span className="task-message-ask-turns">· {k.askProject.turnsCount(message.ask!.turns)}</span>
                                )}
                                <span className="task-link-icon" aria-hidden="true">
                                  <ArrowUpRightIcon size={13} />
                                </span>
                              </button>
                            </div>
                          )}
                          {chosen && searching && (
                            <button type="button" className="ghost small-button" onClick={showResults}>
                              {search.back}
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </div>
              ))}
            </div>
          ) : (
            <p className="task-empty">{k.noMessages}</p>
          )}
        </>
      )}
      {children}
    </section>
  );
}

function PartyFilter({
  label,
  any,
  special,
  choices,
  value,
  change,
}: {
  label: string;
  any: string;
  special: string;
  choices: { id: string; title: string }[];
  value: string;
  change: (value: string) => void;
}) {
  // A rolling history can lose the last message from a chat while its filter is selected.
  const [pickedTitle, setPickedTitle] = useState('');
  return (
    <label className="task-party-filter small">
      <span>{label}</span>
      <select
        value={value}
        onChange={(event) => {
          setPickedTitle(event.target.selectedOptions[0]?.text ?? '');
          change(event.target.value);
        }}
      >
        <option value="">{any}</option>
        <option value={NO_THREAD}>{special}</option>
        {value && value !== NO_THREAD && !choices.some((choice) => choice.id === value) && (
          <option value={value}>{pickedTitle || value}</option>
        )}
        {choices.map(({ id, title }) => (
          <option key={id} value={id}>
            {title}
          </option>
        ))}
      </select>
    </label>
  );
}

function MessageHeading({
  row,
  terms,
  stamp,
  clock,
}: {
  row: MessageRow;
  terms: string[];
  stamp: Intl.DateTimeFormat;
  clock?: Intl.DateTimeFormat;
}) {
  const k = useT().taskGroup;
  const { createdAt } = row.message;
  const fullTime = stamp.format(createdAt);
  return (
    <span className="task-message-head small">
      <span className="task-message-from">
        <Highlight text={row.sender} terms={terms} />
        {row.agent && (
          <span className="task-message-agent">
            {' '}
            · <Highlight text={row.agent} terms={terms} />
          </span>
        )}
      </span>
      <span aria-hidden="true">→</span>
      <span className="task-message-to">
        <span className="visually-hidden">{k.messageTo} </span>
        <Highlight text={row.recipient} terms={terms} />
      </span>
      {row.message.toUser && <span className="muted">{row.message.handledAt != null ? k.handled : k.forMe}</span>}
      {row.message.toLead && row.message.ask?.status === 'streaming' && <span className="task-tag">{k.askProject.statusStreaming}</span>}
      {row.message.toLead && row.message.ask?.status === 'error' && (
        <span className="task-tag task-message-held">{k.askProject.statusError}</span>
      )}
      {row.message.toLead && row.message.ask?.status === 'aborted' && <span className="task-tag">{k.askProject.statusAborted}</span>}
      {row.message.held && <span className="task-tag task-message-held">{k.heldMessage}</span>}
      {row.message.expectReply && <span className="task-tag">{k.expectReplyMessage}</span>}
      {row.message.replyCycle && <span className="task-tag task-message-held">{k.replyCycleMessage}</span>}
      <time className="muted" dateTime={new Date(createdAt).toISOString()} title={fullTime} aria-label={fullTime}>
        {clock ? clock.format(createdAt) : fullTime}
      </time>
    </span>
  );
}
