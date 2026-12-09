import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider.tsx';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { AddButton } from '../upload/AddButton.tsx';
import { HeartIcon, INPUT_CLASS, Panel, PeopleIcon, SearchIcon, SettingsIcon, Wordmark } from '../ui.tsx';

const ICON_LINK =
  'flex size-10 shrink-0 items-center justify-center rounded-md text-ink hover:bg-label/40 ' +
  'focus-visible:outline-2 focus-visible:outline-accent aria-[current=page]:text-accent';

/** The bar across the top of every page behind the member gate. */
export function Header() {
  const { signOut } = useAuth();
  const { user, library, libraries, libraryId, switchLibrary, isAdmin } = useLibrary();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const query = params.get('q') ?? '';
  const [text, setText] = useState(query);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);

  // Follows the address, so that going back empties the box again.
  useEffect(() => setText(query), [query]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !menu.current?.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [menuOpen]);

  const search = (value: string) => {
    setText(value);
    const trimmed = value.trim();
    // One history entry for a whole search, however many letters it took to type.
    navigate(trimmed ? `/?q=${encodeURIComponent(trimmed)}` : '/', { replace: query !== '' });
  };

  return (
    <header className="sticky top-0 z-30 -mx-4 flex h-16 items-center gap-2 border-b-[1.5px] border-ink bg-paper px-4 sm:gap-3">
      <Link to="/" className="shrink-0 rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent" aria-label="Replay, all photos and videos">
        <Wordmark className="text-2xl" />
      </Link>

      <label className="relative ml-1 min-w-0 flex-1 sm:ml-4 sm:max-w-md">
        <span className="sr-only">Search</span>
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-pencil" />
        <input
          type="search"
          value={text}
          onChange={(event) => search(event.target.value)}
          placeholder="Search people, places, things, dates"
          className={`${INPUT_CLASS} py-2 pl-9`}
        />
      </label>

      <div className="ml-auto flex items-center gap-1">
        <NavLink to="/people" className={ICON_LINK} aria-label="People" title="People">
          <PeopleIcon />
        </NavLink>
        <NavLink to="/favorites" className={ICON_LINK} aria-label="Your favourites" title="Your favourites">
          <HeartIcon />
        </NavLink>
        <AddButton />
        <div ref={menu} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen(!menuOpen)}
            aria-expanded={menuOpen}
            aria-haspopup="menu"
            aria-label="Menu"
            className={ICON_LINK}
          >
            <SettingsIcon />
          </button>
          {menuOpen && (
            <Panel className="absolute top-12 right-0 w-64 overflow-hidden py-1 text-sm">
              <div role="menu">
              <div className="border-b-[1.5px] border-ink px-4 py-3">
                <p className="truncate font-display text-lg font-bold tracking-wide uppercase">{library?.name ?? 'Library'}</p>
                <p className="truncate font-mono text-[11px] text-pencil">{user.email ?? user.displayName}</p>
              </div>
              {libraries
                .filter((choice) => choice.id !== libraryId)
                .map((choice) => (
                  <button
                    key={choice.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      switchLibrary(choice.id);
                    }}
                    className="block w-full truncate px-4 py-2.5 text-left hover:bg-label/40"
                  >
                    Switch to {choice.name}
                  </button>
                ))}
              {isAdmin && (
                <>
                  <Link to="/cleanup" role="menuitem" onClick={() => setMenuOpen(false)} className="block px-4 py-2.5 hover:bg-label/40">
                    Tidy up
                  </Link>
                  <Link to="/admin" role="menuitem" onClick={() => setMenuOpen(false)} className="block px-4 py-2.5 hover:bg-label/40">
                    Manage the library
                  </Link>
                </>
              )}
              <button type="button" role="menuitem" onClick={signOut} className="block w-full px-4 py-2.5 text-left hover:bg-label/40">
                Sign out
              </button>
              </div>
            </Panel>
          )}
        </div>
      </div>
    </header>
  );
}
