// 最終合成：ビジョンモード（カラーテーブル差し替え）→ 粒ノイズ・走査線 → HUD → CRT 消灯
//  - Recipe 10：粒ノイズは 3 フレームに 1 回、走査線は 4 フレームで 1px だけ動かす（圧縮に食われない）
//  - Recipe 11：横線 → 丸い点 → 消灯。黒レベルは浮かせない
import * as THREE from 'three';

export function finalShader(hud: THREE.Texture) {
  return {
    uniforms: {
      tDiffuse: { value: null as THREE.Texture | null },
      tHud: { value: hud },
      uVision: { value: new THREE.Vector3(1, 0, 0) }, // FUI / THERMAL / NIGHT の重み
      uFrame: { value: 0 },
      uRes: { value: new THREE.Vector2(1920, 1080) },
      uCrt: { value: 0 },
      uGlitch: { value: 0 },
      uHudA: { value: 1 },
      uSceneA: { value: 1 },
    },
    vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse; uniform sampler2D tHud;
      uniform vec3 uVision; uniform float uFrame; uniform vec2 uRes; uniform float uCrt; uniform float uGlitch; uniform float uHudA; uniform float uSceneA;
      varying vec2 vUv;
      float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      vec3 thermal(float x){
        // 濃紺 → 紫 → 赤橙 → 黄
        vec3 a = vec3(0.02, 0.02, 0.12), b = vec3(0.35, 0.05, 0.45), c = vec3(0.95, 0.30, 0.10), d = vec3(1.0, 0.92, 0.35);
        return x < 0.33 ? mix(a, b, x / 0.33) : x < 0.66 ? mix(b, c, (x - 0.33) / 0.33) : mix(c, d, (x - 0.66) / 0.34);
      }
      void main(){
        vec2 uv = vUv;
        // CRT 消灯：前半で縦に潰して横線、後半で横に潰して点
        float sy = 1.0, sx = 1.0, glow = 0.0;
        if (uCrt > 0.0) {
          sy = mix(1.0, 0.003, smoothstep(0.0, 0.45, uCrt));
          sx = mix(1.0, 0.004, smoothstep(0.45, 0.8, uCrt));
          glow = smoothstep(0.0, 0.45, uCrt) * (1.0 - smoothstep(0.8, 1.0, uCrt));
        }
        vec2 q = (uv - 0.5) / vec2(sx, sy) + 0.5;
        // グリッチ：横の帯をずらす
        if (uGlitch > 0.0) {
          float band = floor(uv.y * 24.0 + floor(uFrame / 2.0) * 7.0);
          float r = h21(vec2(band, floor(uFrame / 2.0)));
          if (r < uGlitch * 0.6) q.x += (r - 0.3) * 0.08 * uGlitch;
        }
        if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); return; }
        vec3 c = texture2D(tDiffuse, q).rgb * uSceneA;
        float l = dot(c, vec3(0.299, 0.587, 0.114));
        // OutputPass の後（sRGB）なので、背景の黒（約 0.15）を 0 に合わせてから当てる
        vec3 th = thermal(clamp(pow(max(l - 0.17, 0.0) * 1.25, 0.75) * 1.2, 0.0, 1.0));
        vec3 nv = vec3(0.004, 0.02, 0.01) + vec3(0.25, 1.0, 0.42) * pow(max(l - 0.15, 0.0) * 1.2, 0.85) * 1.5;
        c = c * uVision.x + th * uVision.y + nv * uVision.z;
        // 粒ノイズ（3 フレームに 1 回更新）と走査線（4 フレームで 1px）
        vec2 px = floor(q * uRes);
        float g = h21(px + floor(uFrame / 3.0) * 17.0) - 0.5;
        c += g * 0.035 * (0.25 + l);
        float scan = mod(px.y + floor(uFrame / 4.0), 3.0) < 1.0 ? 0.9 : 1.0;
        c *= scan;
        // 周辺減光
        vec2 d = q - 0.5; c *= 1.0 - dot(d, d) * 0.55;
        // HUD（ビジョンモードの影響を受けない）
        vec4 hud = texture2D(tHud, q);
        c = mix(c, hud.rgb, hud.a * uHudA);
        // CRT の輝線
        c += glow * vec3(0.75, 0.85, 1.0) * (1.0 - smoothstep(0.0, 0.5, abs(uv.y - 0.5) / max(sy, 0.003) * 0.5)) * (1.0 - smoothstep(0.35, 0.5, abs(uv.x - 0.5) / max(sx, 0.004) * 0.5));
        if (uCrt > 0.8) c *= 1.0 - smoothstep(0.8, 1.0, uCrt);
        gl_FragColor = vec4(max(c, 0.0), 1.0);
      }`,
  };
}
