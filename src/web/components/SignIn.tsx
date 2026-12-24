import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { useT } from '../i18n';
import { codeFromInput, signInFailure, type SignInFailure, type SignInWhere } from '../signin';
import { Logo } from './Logo';
import { SeasonalBackdrop } from './SeasonalBackdrop';
import '../dialogs.css';

/**
 * Shown while this browser is not signed in (design §11.4): a sign-in link from Harness Relay on the
 * computer signs it in, opened here or pasted (or its code alone), from another browser that is signed
 * in (Settings, Open on another device), the link the server printed in its terminal (which fills it in
 * by itself), `npm run login` or the desktop app's menu (`where`). The desktop app looks for
 * `data-signin` to tell that its window shows this page (it then opens it with a new link).
 */
export function SignIn({ error, where = 'terminal', onSignedIn }: { error?: SignInFailure; where?: SignInWhere; onSignedIn: () => void }) {
  const t = useT();
  const s = t.signIn;
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const typed = codeFromInput(code);
    if (!typed || busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      await api.signIn(typed);
      onSignedIn();
    } catch (err) {
      setFailure(signInFailure(err));
    } finally {
      setBusy(false);
    }
  };

  const note = failure && { expired: s.expired, offline: s.noAnswer, tooMany: s.tooMany, other: failure.message }[failure.problem];

  return (
    <main className="signin" data-signin="">
      <SeasonalBackdrop intensity="hero" />
      <section className="card signin-card">
        <header className="signin-head">
          <Logo size={40} seasonal />
          <h1>{s.title}</h1>
        </header>
        <p>{s.intro}</p>
        <ol className="signin-steps">
          {s.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        {note && (
          <p className={`signin-problem ${failure.problem === 'offline' ? 'offline' : ''}`} role="alert">
            {note}
          </p>
        )}
        <form className="signin-form" onSubmit={(e) => void submit(e)}>
          <label className="field">
            <span>{s.codeLabel}</span>
            <input
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="ABCD-EFGH"
              autoComplete="one-time-code"
              autoCapitalize="off"
              spellCheck={false}
              autoFocus
            />
          </label>
          <button type="submit" className="primary" disabled={busy || !code.trim()}>
            {busy ? s.signingIn : s.submit}
          </button>
        </form>
        <h2>{s.whereTitle}</h2>
        <ul className="signin-where">
          {where === 'desktop-window' ? (
            // The desktop app has no terminal: its menu opens the window again with a new sign-in link…
            <li>{s.whereDesktopWindow}</li>
          ) : where === 'desktop-browser' ? (
            // …or the chat in the browser.
            <li>{s.whereDesktop}</li>
          ) : (
            <>
              <li>{s.whereTerminal}</li>
              <li>
                {s.whereLogin} <code>npm run login</code>
              </li>
            </>
          )}
        </ul>
        <p className="muted small">{s.why}</p>
      </section>
    </main>
  );
}
