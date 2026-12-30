import { useEffect, useRef, useState } from 'react';
import type { OutlookPsConnection } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { Loading } from './Loading';

/** Zero-OAuth Outlook Mail & Calendar sign-in via Microsoft Graph PowerShell device code. */
export function OutlookPsSignIn({
  kind,
  view,
  setView,
}: {
  kind: 'mail' | 'calendar';
  view?: OutlookPsConnection;
  setView: (value: OutlookPsConnection) => void;
}) {
  const t = useT();
  const a = t.apps;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);

  const act = async (request: () => Promise<OutlookPsConnection>) => {
    const id = ++revision.current;
    setBusy(true);
    setError('');
    try {
      const next = await request();
      if (id === revision.current) setView(next);
    } catch (e) {
      if (id === revision.current) setError((e as Error).message);
    } finally {
      if (id === revision.current) setBusy(false);
    }
  };

  useEffect(() => {
    void act(api.outlookStatus);
    return () => {
      revision.current++;
    };
  }, []);

  const sending = view?.status === 'connected' ? view.sending : undefined;
  const signIn = view?.status === 'signing-in' ? view : sending?.status === 'signing-in' ? sending : undefined;
  const pending = view?.status === 'installing' || Boolean(signIn);

  useEffect(() => {
    if (!pending || busy) return;
    let stopped = false;
    const id = revision.current;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await api.outlookStatus();
        if (stopped || id !== revision.current) return;
        setError('');
        setView(next);
        if (
          next.status !== 'installing' &&
          next.status !== 'signing-in' &&
          !(next.status === 'connected' && next.sending?.status === 'signing-in')
        )
          return;
      } catch (e) {
        if (stopped || id !== revision.current) return;
        setError((e as Error).message);
      }
      timer = setTimeout(poll, 1000);
    };
    timer = setTimeout(poll, 1000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [pending, busy, setView]);

  const button = (label: string, request: () => Promise<OutlookPsConnection>) => (
    <button type="button" className="ghost small-button" disabled={busy} onClick={() => void act(request)}>
      {label}
    </button>
  );

  return (
    <section className="quick-connect-card outlook-ps-setup" aria-label={a.outlookPsTitle}>
      <h5>{a.outlookPsTitle}</h5>
      <p className="muted small">{a.outlookPsHint}</p>
      {view?.status === 'missing-powershell' && (
        <>
          <p className="muted small">{a.outlookPsPowerShell}</p>
          <div className="form-actions">{button(a.installPowerShell, api.outlookInstall)}</div>
        </>
      )}
      {view?.status === 'missing-module' && <div className="form-actions">{button(a.outlookPsInstallGraph, api.outlookInstall)}</div>}
      {view?.status === 'signed-out' && <div className="form-actions">{button(a.outlookPsSignIn, api.outlookConnect)}</div>}
      {view?.status === 'installing' && <p role="status">{a.outlookPsInstalling}</p>}
      {signIn && (
        <div className="teams-setup" role="status">
          {signIn.code ? (
            <>
              <p>
                {a.teamsCode} <strong>{signIn.code}</strong>
              </p>
              <a
                href={signIn.url === 'https://login.microsoft.com/device' ? signIn.url : 'https://microsoft.com/devicelogin'}
                target="_blank"
                rel="noreferrer"
              >
                {a.openMicrosoft}
              </a>
            </>
          ) : (
            <p>{a.outlookPsWaiting}</p>
          )}
        </div>
      )}
      {pending && (
        <div className="form-actions">{button(t.common.cancel, sending ? api.disconnectOutlookSending : api.outlookDisconnect)}</div>
      )}
      {view?.status === 'connected' && (
        <div className="teams-setup">
          <div className="form-actions">
            <span>
              <strong>{view.account}</strong> · {t.connectors.oauth.connected}
            </span>
            {button(a.disconnect, api.outlookDisconnect)}
          </div>
          {kind === 'mail' && (
            <>
              <p className="muted small">{a.outlookPsSendHint}</p>
              <div className="form-actions">
                {view.canSend ? (
                  <>
                    <span className="badge">{a.outlookPsSendEnabled}</span>
                    {button(a.outlookPsDisableSend, api.disconnectOutlookSending)}
                  </>
                ) : (
                  sending?.status !== 'signing-in' && button(a.outlookPsEnableSend, api.outlookSending)
                )}
              </div>
              {sending?.status === 'error' && (
                <p role="alert" className="error-line">
                  {sending.message}
                </p>
              )}
            </>
          )}
        </div>
      )}
      {view?.status === 'error' && (
        <p role="alert" className="error-line">
          {view.message}
        </p>
      )}
      {error && (
        <p role="alert" className="error-line">
          {error}
        </p>
      )}
      {view?.status === 'error' ? (
        <div className="form-actions">
          {view.retry === 'install' ? button(a.retryInstall, api.outlookInstall) : button(a.checkAgain, api.outlookDisconnect)}
        </div>
      ) : (
        !view && error && <div className="form-actions">{button(a.checkAgain, api.outlookStatus)}</div>
      )}
      {!view && !error && <Loading />}
    </section>
  );
}
