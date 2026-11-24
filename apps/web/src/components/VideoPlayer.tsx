import Artplayer from 'artplayer';
import { useEffect, useRef } from 'react';

/**
 * ArtPlayer 包装。原生 <video> 交给 ArtPlayer 接管，
 * 所以 Range / 206 仍然由浏览器按需发请求，进度条拖动逻辑不变。
 */
export default function VideoPlayer({
  src,
  poster,
  className,
}: {
  src: string;
  poster?: string;
  className?: string;
}) {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!container.current) return;

    const art = new Artplayer({
      container: container.current,
      url: src,
      // Artplayer 5 会校验参数类型：poster 传 undefined 会直接抛错，
      // 分享页没有缩略图，异常会把整个 React 树卸载成白屏
      ...(poster ? { poster } : {}),
      autoplay: false,
      volume: 0.7,
      theme: '#0ea5e9',
      hotkey: true,
      setting: true,
      playbackRate: true,
      aspectRatio: true,
      fullscreen: true,
      fullscreenWeb: true,
      pip: true,
      airplay: true,
      miniProgressBar: true,
      moreVideoAttr: {
        playsInline: true,
        preload: 'metadata',
      } as unknown as Record<string, string>,
    });

    return () => {
      art.destroy(false);
    };
  }, [poster, src]);

  return <div ref={container} className={className} />;
}
