'use client';

// The docs' own navigation: the sidebar on a wide screen, a bar with a drawer on a phone, and the search over titles and
// headings. The index arrives with the page; a search sends nothing anywhere.
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { CHECK_PATH } from '@core/constants';
import { docPath, DOCS_TEXT, type IndexEntry } from '@core/copy/docs';

import { Icon } from '../landing/Icon';
import { Wordmark } from '../site/Wordmark';

import { DocLink } from './DocLink';

const GROUPS = ['use', 'dev'] as const;

function Nav({ index, onPick }: { readonly index: readonly IndexEntry[]; readonly onPick?: () => void }) {
  const path = usePathname();
  return (
    <nav aria-label={DOCS_TEXT.nav} className="dc-nav">
      {GROUPS.map((group) => (
        <div key={group}>
          <p>{DOCS_TEXT.groups[group]}</p>
          <ul>
            {index
              .filter((entry) => entry.group === group)
              .map((entry) => (
                <li key={entry.slug}>
                  <DocLink to={entry.slug} aria-current={path === docPath(entry.slug) ? 'page' : undefined} onClick={onPick}>
                    {entry.title}
                  </DocLink>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

interface Hit {
  readonly key: string;
  readonly href: string;
  readonly title: string;
  readonly under: string;
}

function hitsFor(index: readonly IndexEntry[], query: string): readonly Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter((w) => w !== '');
  const has = (text: string) => words.every((w) => text.toLowerCase().includes(w));
  const page = (e: IndexEntry): Hit => ({ key: e.slug, href: docPath(e.slug), title: e.title, under: e.summary });
  if (words.length === 0) return index.map(page);
  return [
    ...index.filter((e) => has(e.title)).map(page),
    ...index.flatMap((e) =>
      e.headings.filter((h) => has(`${e.title} ${h.text}`) && !has(e.title)).map((h) => ({ key: `${e.slug}#${h.id}`, href: `${docPath(e.slug)}#${h.id}`, title: h.text, under: e.title })),
    ),
  ];
}

function Search({ index, onClose }: { readonly index: readonly IndexEntry[]; readonly onClose: () => void }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const hits = hitsFor(index, query);
  const current = hits[Math.min(active, hits.length - 1)];

  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  useEffect(() => {
    document.querySelector('.dc-hits [aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, query]);

  const open = (hit: Hit) => {
    onClose();
    router.push(hit.href);
  };
  return (
    <dialog
      ref={dialog}
      className="dc-search"
      aria-label={DOCS_TEXT.search}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="dc-search-inner">
        <div className="dc-search-field">
          <input
            type="text"
            role="combobox"
            aria-label={DOCS_TEXT.searchLabel}
            aria-expanded="true"
            aria-controls="dc-hits"
            aria-autocomplete="list"
            aria-activedescendant={current ? `dc-hit-${current.key}` : undefined}
            placeholder={DOCS_TEXT.search}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setActive((now) => (hits.length === 0 ? 0 : (Math.min(now, hits.length - 1) + step + hits.length) % hits.length));
              } else if (event.key === 'Enter' && current) {
                event.preventDefault();
                open(current);
              }
            }}
          />
          <button type="button" className="dc-icon-button" aria-label={DOCS_TEXT.closeSearch} onClick={onClose}>
            <Icon name="cross" />
          </button>
        </div>
        <ul className="dc-hits" id="dc-hits" role="listbox" aria-label={DOCS_TEXT.search}>
          {hits.map((hit) => (
            <li key={hit.key} id={`dc-hit-${hit.key}`} role="option" aria-selected={hit === current} onClick={() => open(hit)}>
              <b>{hit.title}</b>
              <span>{hit.under}</span>
            </li>
          ))}
        </ul>
        <p className="dc-search-note" role="status">
          {hits.length === 0 ? DOCS_TEXT.noResults : DOCS_TEXT.searchNote}
        </p>
      </div>
    </dialog>
  );
}

function Drawer({ index, onClose }: { readonly index: readonly IndexEntry[]; readonly onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    if (element && !element.open) element.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="dc-drawer"
      aria-label={DOCS_TEXT.nav}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <div className="dc-drawer-inner">
        <button type="button" className="dc-icon-button" aria-label={DOCS_TEXT.closeMenu} autoFocus onClick={onClose}>
          <Icon name="cross" />
        </button>
        <a className="btn btn-primary" href={CHECK_PATH}>
          {DOCS_TEXT.app}
        </a>
        <Nav index={index} onPick={onClose} />
        <Link className="dc-home" href="/">
          {DOCS_TEXT.home}
        </Link>
      </div>
    </dialog>
  );
}

export function Chrome({ index }: { readonly index: readonly IndexEntry[] }) {
  const [open, setOpen] = useState<'search' | 'menu' | null>(null);
  const path = usePathname();
  const last = useRef(path);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen('search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // A new page without a full load: the reader starts at its beginning, unless the address names a heading.
  useEffect(() => {
    if (last.current === path) return;
    last.current = path;
    if (window.location.hash === '') document.getElementById('main')?.focus({ preventScroll: true });
  }, [path]);

  const brand = (
    <Link className="wm-link dc-brand" href="/">
      <Wordmark />
      <span>{DOCS_TEXT.name}</span>
    </Link>
  );
  return (
    <>
      <a className="skip" href="#main">
        {DOCS_TEXT.skip}
      </a>
      <aside className="dc-side">
        {brand}
        <button type="button" className="dc-find" onClick={() => setOpen('search')}>
          <span>{DOCS_TEXT.search}</span>
          <kbd>{DOCS_TEXT.searchKey}</kbd>
        </button>
        <a className="btn btn-primary" href={CHECK_PATH}>
          {DOCS_TEXT.app}
        </a>
        <Nav index={index} />
      </aside>
      <header className="dc-bar">
        {brand}
        <div>
          <button type="button" className="dc-bar-button" onClick={() => setOpen('search')}>
            {DOCS_TEXT.searchShort}
          </button>
          <button type="button" className="dc-bar-button" aria-haspopup="dialog" onClick={() => setOpen('menu')}>
            {DOCS_TEXT.menu}
          </button>
        </div>
      </header>
      {open === 'search' && <Search index={index} onClose={() => setOpen(null)} />}
      {open === 'menu' && <Drawer index={index} onClose={() => setOpen(null)} />}
    </>
  );
}
