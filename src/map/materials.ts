// TOKYO SCHOOL MAP の描画素材。
// 色は palette に一元管理し、強調色（橙）はカットごとに 4 か所までしか使わない（Recipe 05）。
import * as THREE from 'three';

export const PALETTE = {
  bg: '#020305',
  line: '#d8e4ee', // 低彩度の白
  dim: '#7c8b99', // 灰
  pale: '#9ec3e6', // 淡青
  accent: '#ff7a26', // 強調色（橙）はこの 1 色だけ
  night: '#39ff6a',
} as const;

const VH = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
#include <clipping_planes_pars_vertex>
`;
const VT = /* glsl */ `
  vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <logdepthbuf_vertex>
  #include <clipping_planes_vertex>
`;
const FH = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
#include <clipping_planes_pars_fragment>
`;
const FT = /* glsl */ `
  #include <clipping_planes_fragment>
  #include <logdepthbuf_fragment>
`;

/** 対数深度・クリップ面に対応したシェーダー素材を作る。vs/fs は main の中身（transformed を決める／gl_FragColor を決める） */
export function mat(opts: {
  uniforms: Record<string, THREE.IUniform>;
  vsHead?: string; vs: string; fsHead?: string; fs: string;
  transparent?: boolean; blending?: THREE.Blending; depthWrite?: boolean; depthTest?: boolean; depthFunc?: THREE.DepthModes; side?: THREE.Side;
  polygonOffset?: number;
}) {
  const m = new THREE.ShaderMaterial({
    uniforms: opts.uniforms,
    vertexShader: `${VH}\n${opts.vsHead ?? ''}\nvoid main(){\n${opts.vs}\n${VT}\n}`,
    fragmentShader: `${FH}\n${opts.fsHead ?? ''}\nvoid main(){\n${FT}\n${opts.fs}\n}`,
    transparent: opts.transparent ?? true,
    blending: opts.blending ?? THREE.NormalBlending,
    depthWrite: opts.depthWrite ?? false,
    depthTest: opts.depthTest ?? true,
    side: opts.side ?? THREE.FrontSide,
    clipping: true,
  });
  if (opts.depthFunc !== undefined) m.depthFunc = opts.depthFunc;
  if (opts.polygonOffset) { m.polygonOffset = true; m.polygonOffsetFactor = opts.polygonOffset; m.polygonOffsetUnits = opts.polygonOffset; }
  return m;
}

export const col = (c: string) => new THREE.Color(c);

/** 共有ユニフォーム（フレームごとに film.ts が書き換える） */
export function createU() {
  return {
    uPx: { value: 1 }, // 1080p に対する解像度の倍率（点の大きさ用）
    uTime: { value: 0 },
    // 等高線
    uScanH: { value: -10 },
    uContourA: { value: 0 },
    // 広域レイヤー
    uPopA: { value: 0 }, uPopGrow: { value: 0 },
    uRailA: { value: 0 },
    uSchoolA: { value: 0 }, uWard: { value: -1 }, uWard2: { value: -1 }, uWardA: { value: 0 },
    uHeatA: { value: 0 }, uHeatGrow: { value: 0 },
    // エリア共通（エリアごとの出し入れは scene.ts の areaU）
    uCityY: { value: 1 }, uXray: { value: 0.22 },
    // 道のり（uRouteP は通し距離 m）・地下鉄の地表線・目印・歩く人の輪
    uRouteA: { value: 0 }, uRouteP: { value: 0 }, uRouteFar: { value: 1e7 }, uBldA: { value: 0 }, uCostA: { value: 0 }, uPathA: { value: 0 }, uPathP: { value: 0 }, uNetA: { value: 0 }, uPlatA: { value: 0 }, uLevelY: { value: -1e6 }, uRailRibbonA: { value: 1 }, uTerrA: { value: 0 }, uSurfA: { value: 0 }, uMarkA: { value: 0 }, uRunnerA: { value: 0 },
    uCrowdA: { value: 0 }, uRunner: { value: new THREE.Vector3() },
    // カメラのそばの建物を切り抜く（低空追尾でビルの中に入っても前が見えるように）
    uCam: { value: new THREE.Vector3() }, uTgt: { value: new THREE.Vector3() }, uCut: { value: 0 },
  };
}
export type U = ReturnType<typeof createU>;
