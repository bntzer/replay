import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useNavigate, useSearchParams } from 'react-router';
import { useAuth } from '../auth/AuthProvider.tsx';
import { useLibrary } from '../data/LibraryProvider.tsx';
import { AddButton } from '../upload/AddButton.tsx';
import { HeartIcon, PeopleIcon, SearchIcon, SettingsIcon, Wordmark } from '../ui.tsx';

const ICON_LINK =
  'flex size-10 shrink-0 items-center justify-center rounded-lg text-stone-300 transition hover:bg-stone-800 hover:text-stone-100 ' +
  'focus-visible:outline-2 focus-visible:outline-amber-400 aria-[current=page]:text-amber-400';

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
    <header className="sticky top-0 z-30 -mx-4 flex h-16 items-center gap-2 bg-stone-950/90 px-4 backdrop-blur sm:gap-3">
      <Link to="/" className="shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-amber-400" aria-label="Replay, all photos and videos">
        <Wordmark className="text-2xl" />
      </Link>

      <label className="relative ml-1 min-w-0 flex-1 sm:ml-4 sm:max-w-md">
        <span className="sr-only">Search</span>
        <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone-500" />
        <input
          type="search"
          value={text}
          onChange={(event) => search(event.target.value)}
          placeholder="Search people, places, things, dates"
          className="w-full rounded-lg border border-transparent bg-stone-900 py-2 pr-3 pl-9 text-sm text-stone-100 placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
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
            <div role="menu" className="absolute top-12 right-0 w-64 overflow-hidden rounded-xl bg-stone-900 py-1 text-sm shadow-2xl ring-1 ring-white/10">
              <div className="border-b border-stone-800 px-4 py-3">
                <p className="truncate font-medium">{library?.name ?? 'Library'}</p>
                <p className="truncate text-xs text-stone-400">{user.email ?? user.displayName}</p>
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
                    className="block w-full truncate px-4 py-2.5 text-left hover:bg-stone-800"
                  >
                    Switch to {choice.name}
                  </button>
                ))}
              {isAdmin && (
                <>
                  <Link to="/cleanup" role="menuitem" onClick={() => setMenuOpen(false)} className="block px-4 py-2.5 hover:bg-stone-800">
                    Tidy up
                  </Link>
                  <Link to="/admin" role="menuitem" onClick={() => setMenuOpen(false)} className="block px-4 py-2.5 hover:bg-stone-800">
                    Manage the library
                  </Link>
                </>
              )}
              <button type="button" role="menuitem" onClick={signOut} className="block w-full px-4 py-2.5 text-left hover:bg-stone-800">
                Sign out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
