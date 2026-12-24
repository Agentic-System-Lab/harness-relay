import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import 'highlight.js/styles/github-dark.css';
import './styles.css';
import './seasonal.css';
import { App } from './App';
import { LoadFailed, PAGE_LOAD_FAILED } from './components/Deferred';
import { OAuthCallback } from './components/OAuthCallback';
import { CALLBACK_PATH } from './oauth';
import { I18nProvider, currentLang, loadMessages } from './i18n';
import { startSeasonal } from './seasonal';
import { startTheme } from './theme';
import { api } from './api';
import { watchVersion } from './update';
import { markdownGate } from './markdownGate';

// iOS Safari ignores the viewport's user-scalable=no; this stops its pinch zoom.
document.addEventListener('gesturestart', (e) => e.preventDefault());

// The light or dark theme chosen in Settings, or the system's (index.html set it already, before drawing).
startTheme();

// Seasonal ambient visuals for the current date and interface language (on by default).
startSeasonal(currentLang());

// A long reply is read in a worker, within its time limit, and drawn from what it sends back (markdownGate.ts): the
// workers start now, before any reply, and the @mention rule reads only short texts on the page.
markdownGate();

// Updated while this page was open: the page reloads for the new version's code.
watchVersion(api.serverVersion, () => location.reload(), {
  on: (event, listener) => {
    window.addEventListener(event, listener);
    return () => window.removeEventListener(event, listener);
  },
});

// Only the language the page shows is loaded, before it is drawn (i18n.tsx); the other when chosen.
// When they cannot be loaded, the page reloads for them once (chunks.ts), waiting meanwhile; after
// that, it says so in both languages.
const root = createRoot(document.getElementById('root')!);
loadMessages(currentLang()).then(
  () =>
    root.render(
      <StrictMode>
        <I18nProvider>
          {/* The page an OAuth provider's sign-in comes back to: no sign-in of its own, nothing else of the app. */}
          {location.pathname === CALLBACK_PATH ? <OAuthCallback /> : <App />}
        </I18nProvider>
      </StrictMode>,
    ),
  (err: unknown) => {
    console.error(err);
    root.render(<LoadFailed {...PAGE_LOAD_FAILED} />);
  },
);
