import {
  useState,
  type AnchorHTMLAttributes,
  type MouseEvent,
  type ReactNode,
} from 'react';

import { errorMessage } from './api';
import { openExternalUrl } from './externalLink';

type ExternalLinkAnchorProps = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  'href' | 'target'
> & {
  href: string;
  children: ReactNode;
};

/**
 * Anchor for GitHub links that must open in the user's default browser.
 *
 * It keeps a real `href` for accessibility and copying, but intercepts the click:
 * `target="_blank"` would be silently dropped by Tauri's deny-by-default
 * new-window policy on WebView2. The backend command performs the browser handoff
 * and re-validates the URL. A failure is shown next to the link instead of
 * leaving the click without any feedback.
 */
export function ExternalLinkAnchor({
  href,
  onClick,
  rel = 'noreferrer noopener',
  children,
  ...rest
}: ExternalLinkAnchorProps) {
  const [error, setError] = useState<string | null>(null);

  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    setError(null);
    void openExternalUrl(href).catch((failure: unknown) => {
      setError(errorMessage(failure));
    });
  }

  return (
    <>
      <a {...rest} href={href} target="_blank" rel={rel} onClick={handleClick}>
        {children}
      </a>
      {error !== null && (
        <span className="external-link-error" role="alert">
          无法在浏览器中打开链接：{error}
        </span>
      )}
    </>
  );
}
