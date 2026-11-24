import { useCallback, useEffect, useState } from 'react';
import { api, type Me } from './lib/api.js';
import Files from './components/Files.js';
import Login from './components/Login.js';
import SharePage from './components/SharePage.js';

function shareTokenFromPath(): string | null {
  const match = /^\/s\/([^/]+)\/?$/.exec(window.location.pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

export default function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [shareToken] = useState<string | null>(() => shareTokenFromPath());
  const handleMeChange = useCallback((next: Me) => setMe(next), []);

  useEffect(() => {
    if (shareToken) return;
    api
      .me()
      .then((result) => setMe(result.user))
      .catch(() => setMe(null));
  }, [shareToken]);

  // 公开分享页不需要登录
  if (shareToken) return <SharePage token={shareToken} />;

  if (me === undefined) {
    return (
      <div className="flex min-h-full items-center justify-center text-sm text-slate-500">正在连接石渠…</div>
    );
  }

  if (me === null) return <Login onLogin={setMe} />;

  return (
    <Files
      me={me}
      onLogout={() => setMe(null)}
      onMeChange={handleMeChange}
    />
  );
}
