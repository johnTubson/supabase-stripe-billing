'use client';

import { useEffect, useRef, useState } from 'react';

const SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

interface Turnstile {
  render(
    container: HTMLElement,
    options: {
      readonly sitekey: string;
      readonly callback: () => void;
      readonly 'error-callback': () => void;
    },
  ): string | null | undefined;
  remove(widgetId: string): void;
}

declare global {
  interface Window {
    /** Missing until the Turnstile script has run. */
    turnstile?: Turnstile;
  }
}

let loading: Promise<Turnstile> | undefined;

function loadTurnstile(): Promise<Turnstile> {
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const fail = (): void => {
      loading = undefined;
      reject(new Error('Turnstile did not load'));
    };
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.onerror = fail;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : fail());
    document.head.append(script);
  });
  return loading;
}

/** Must sit inside a form. Submits it once the visitor passes, with the token as a form field. */
export function HumanCheck({ siteKey }: { readonly siteKey: string }): React.ReactElement {
  const container = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let widget: string | null | undefined;
    let isGone = false;
    loadTurnstile().then(
      (turnstile) => {
        const element = container.current;
        if (isGone || element === null) return;
        widget = turnstile.render(element, {
          sitekey: siteKey,
          callback: () => element.closest('form')?.requestSubmit(),
          'error-callback': () => setFailed(true),
        });
      },
      () => {
        if (!isGone) setFailed(true);
      },
    );
    return () => {
      isGone = true;
      if (widget) window.turnstile?.remove(widget);
    };
  }, [siteKey]);

  return (
    <div className="flex flex-col gap-3">
      <div ref={container} />
      {failed && (
        <p role="alert" className="text-bad text-sm">
          The check could not load. Turn off content blockers for this page and reload it.
        </p>
      )}
    </div>
  );
}
