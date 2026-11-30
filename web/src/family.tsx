import { useEffect, useState } from 'preact/hooks';
import { api, type Family } from './api.ts';

/** Signed-in collinsgames.com account, if the hub's secret is configured here. */
export function useFamily(): Family | null {
  const [family, setFamily] = useState<Family | null>(null);
  useEffect(() => {
    api.family().then((f) => {
      setFamily(f);
      // Visiting the hub's /api/me renews the year-long sign-in cookie, so playing here keeps you signed in.
      if (f.person) fetch(`${f.hub}/api/me`, { credentials: 'include' }).catch(() => {});
    }, () => setFamily(null));
  }, []);
  return family;
}

/** "Playing as …" for family members; a name box and a sign-in link for guests. */
export function WhoAmI({ family, name, setName }: { family: Family | null; name: string; setName: (s: string) => void }) {
  if (family?.person) return <p class="whoami">Playing as <strong>{family.person.name}</strong></p>;
  return (
    <>
      <label>
        Your name
        <input data-testid="player-name" value={name} onInput={(e) => setName(e.currentTarget.value)} maxLength={24} autoComplete="nickname" />
      </label>
      {family?.enabled && (
        <a class="small-link" href={`${family.hub}/sign-in?next=${encodeURIComponent(location.href)}`}>
          Sign in to play as yourself and count your wins
        </a>
      )}
    </>
  );
}
