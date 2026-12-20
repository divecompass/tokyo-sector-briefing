import { Composition, staticFile } from 'remotion';
import { Briefing } from './Briefing';
import { durationSec, type BriefingProps } from './shots';

const FPS = 30;

const defaults: BriefingProps = {
  appUrl: 'http://localhost:4173/',
  playlist: 'demo',
  audio: 'briefing.wav',
};

// TOKYO SCHOOL MAP（map.html）。音声は npm run audio:map で public/school-map.wav を作る
const mapDefaults: BriefingProps = { appUrl: 'http://localhost:4173/', playlist: 'demo', page: 'map.html', school: '', audio: 'school-map.wav' };

export const Root: React.FC = () => (
  <>
  <Composition
    id="Briefing"
    component={Briefing}
    width={1920}
    height={1080}
    fps={FPS}
    durationInFrames={Math.round(durationSec(defaults) * FPS)}
    defaultProps={defaults}
    calculateMetadata={async ({ props }) => {
      // 音声ファイルが無ければ無音で書き出す
      let audio = props.audio;
      if (audio) {
        const ok = await fetch(staticFile(audio), { method: 'HEAD' }).then((r) => r.ok).catch(() => false);
        if (!ok) audio = '';
      }
      // 終わりの余韻（終結音）ぶん 2 秒足す
      return { durationInFrames: Math.round((durationSec(props) + 2) * FPS), props: { ...props, audio } };
    }}
  />
  <Composition
    id="SchoolMap"
    component={Briefing}
    width={1920}
    height={1080}
    fps={FPS}
    durationInFrames={Math.round(durationSec(mapDefaults) * FPS)}
    defaultProps={mapDefaults}
    calculateMetadata={async ({ props }) => {
      let audio = props.audio;
      if (audio) {
        const ok = await fetch(staticFile(audio), { method: 'HEAD' }).then((r) => r.ok).catch(() => false);
        if (!ok) audio = '';
      }
      return { durationInFrames: Math.round(durationSec(props) * FPS), props: { ...props, audio } };
    }}
  />
  </>
);
