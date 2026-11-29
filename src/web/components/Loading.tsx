import { useT } from '../i18n';
import { LogoSpinner } from './Logo';

/**
 * Something still loading: the logo turning, never the word (design language, section 4), named for a
 * screen reader ("Loading…", or `label`). `page`: a page's or a panel's whole content, larger and centred.
 */
export function Loading({ label, page = false }: { label?: string; page?: boolean }) {
  const t = useT();
  return (
    <span className={`loading-spinner${page ? ' page' : ''}`} role="status" aria-label={label ?? t.common.loading}>
      <LogoSpinner size={page ? 28 : 16} />
    </span>
  );
}
