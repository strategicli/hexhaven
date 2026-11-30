import { useEffect, useState } from 'preact/hooks';
import { api, setToken } from './api.ts';
import { useFamily, WhoAmI } from './family.tsx';
import { Icon } from './icons.tsx';
import { Room } from './Room.tsx';
import { Err } from './util.tsx';

const roomCodeFromPath = () => /^\/r\/([A-Za-z0-9]{5})/.exec(location.pathname)?.[1]?.toUpperCase() ?? null;

export function App() {
  const [code, setCode] = useState(roomCodeFromPath());
  useEffect(() => {
    const onPop = () => setCode(roomCodeFromPath());
    addEventListener('popstate', onPop);
    return () => removeEventListener('popstate', onPop);
  }, []);
  const go = (c: string | null) => {
    history.pushState(null, '', c ? `/r/${c}` : '/');
    setCode(c);
  };
  return code ? <Room key={code} code={code} onLeave={() => go(null)} /> : <Home onEnter={go} />;
}

// ---- Home: create / join / import ------------------------------------------

function Home({ onEnter }: { onEnter: (code: string) => void }) {
  const [name, setName] = useState(localStorage.getItem('hh:name') ?? '');
  const [joinCode, setJoinCode] = useState('');
  const [createErr, setCreateErr] = useState('');
  const [importErr, setImportErr] = useState('');
  const family = useFamily();
  const signedIn = !!family?.person;
  const remember = () => localStorage.setItem('hh:name', name.trim());

  const create = async () => {
    setCreateErr('');
    try {
      remember();
      const who = family?.person?.name ?? name.trim();
      const r = await api.create(`${who || 'Someone'}'s game`, name);
      setToken(r.code, r.token);
      onEnter(r.code);
    } catch (e) {
      setCreateErr((e as Error).message);
    }
  };
  const importFile = async (file: File) => {
    setImportErr('');
    try {
      const r = await api.importFile(JSON.parse(await file.text()));
      setToken(r.code, r.token);
      onEnter(r.code);
    } catch (e) {
      setImportErr((e as Error).message);
    }
  };

  return (
    <main class="home">
      <a class="back-link" href="https://collinsgames.com">← All Collins Games</a>
      <h1>⬢ Hexhaven</h1>
      <p class="muted">Family game night.</p>
      <WhoAmI family={family} name={name} setName={setName} />
      <button class="primary" data-testid="create-game" disabled={!signedIn && !name.trim()} onClick={create}>
        <Icon name="plus" /> Create a game
      </button>
      <Err text={createErr} />
      <div class="row">
        <input data-testid="join-code" placeholder="Room code" value={joinCode} maxLength={5} onInput={(e) => setJoinCode(e.currentTarget.value.toUpperCase())} />
        <button data-testid="join-button" disabled={joinCode.length !== 5} onClick={() => (remember(), onEnter(joinCode))}>
          <Icon name="sign-in" /> Join
        </button>
      </div>
      <label class="file">
        <span><Icon name="file-arrow-up" /> Import a saved game</span>
        <input type="file" accept="application/json,.json" onChange={(e) => e.currentTarget.files?.[0] && importFile(e.currentTarget.files[0])} />
      </label>
      <Err text={importErr} />
    </main>
  );
}
