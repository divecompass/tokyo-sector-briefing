import { useEffect, useRef, useState } from 'react';
import { AbsoluteFill, Html5Audio, IFrame, continueRender, delayRender, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { captureQuery, durationSec, type BriefingProps } from './shots';

// アプリを ?capture=1 で iframe に開き、フレームごとに「この時刻を描いて」と頼む。
// アプリは描き終えると briefing:seeked を返すので、それまで Remotion の撮影を待たせる。
export const Briefing: React.FC<BriefingProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const ref = useRef<HTMLIFrameElement>(null);
  const [readyHandle] = useState(() => delayRender('アプリの読み込み待ち', { timeoutInMilliseconds: 10 * 60 * 1000 }));
  const [ready, setReady] = useState(false);
  const src = props.page ? `${props.appUrl}${props.page}?${captureQuery(props)}` : `${props.appUrl}?${captureQuery(props)}`;
  const total = durationSec(props);

  // 読み込み完了の合図を待つ（届くまで hello を送り続ける）
  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'briefing:ready') { setReady(true); continueRender(readyHandle); }
      if (e.data?.type === 'briefing:error') console.error('briefing:', e.data.message);
    };
    window.addEventListener('message', onMsg);
    const t = setInterval(() => ref.current?.contentWindow?.postMessage({ type: 'briefing:hello' }, '*'), 1000);
    return () => { window.removeEventListener('message', onMsg); clearInterval(t); };
  }, [readyHandle]);

  // フレームごとの描画
  useEffect(() => {
    if (!ready) return;
    const handle = delayRender(`frame ${frame}`, { timeoutInMilliseconds: 120000 });
    const id = frame;
    const onMsg = (e: MessageEvent) => {
      if (e.data?.type === 'briefing:seeked' && e.data.id === id) { window.removeEventListener('message', onMsg); continueRender(handle); }
    };
    window.addEventListener('message', onMsg);
    // 本編の後ろ（終結音の余韻）は最後のフレームを保持
    ref.current?.contentWindow?.postMessage({ type: 'briefing:seek', t: Math.min(frame / fps, total - 0.001), id }, '*');
    return () => window.removeEventListener('message', onMsg);
  }, [frame, fps, ready, total]);

  return (
    <AbsoluteFill style={{ backgroundColor: '#030712' }}>
      <IFrame ref={ref} src={src} style={{ width: '100%', height: '100%', border: 0 }} />
      {props.audio ? <Html5Audio src={staticFile(props.audio)} /> : null}
    </AbsoluteFill>
  );
};
