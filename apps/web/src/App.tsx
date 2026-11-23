import { useEffect, useState } from 'react';
import { api, type Me } from './lib/api.js';
import Files from './components/Files.js';
import Login from './components/Login.js';

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);

  useEffect(() => {
    api
      .me()
      .then((result) => setMe(result.user))
      .catch(() => setMe(null));
  }, []);

  if (me === undefined) {
    return (
      <div className="flex min-h-full items-center justify-center text-sm text-slate-500">正在连接石渠…</div>
    );
  }

  if (me === null) return <Login onLogin={setMe} />;

  return <Files me={me} onLogout={() => setMe(null)} />;
}
