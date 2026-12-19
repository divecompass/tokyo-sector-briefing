import { Config } from '@remotion/cli/config';

// WebGL を使うページを撮るので GPU（angle）を使う。GPU が無い環境では --gl=swangle を付けて実行する。
Config.setChromiumOpenGlRenderer('angle');
Config.setVideoImageFormat('jpeg');
Config.setJpegQuality(92);
// 1 タブで約 60MB の地図データを読むため、並列数は控えめに
Config.setConcurrency(1);
