<script lang="ts">
  /* Chromatic glitch over the playing artwork. The shader is the SwiftUI Blocks Chromatic
   * Glitch Shader translated to WebGL: red/blue split by up to 7 px, horizontal bands jumping
   * up to 26 px at 10 Hz, and 3 px scan lines. `uAmount` comes from the track's normalized
   * loudness / bass / treble envelopes at the playhead, so louder and heavier passages are more
   * pronounced. It only mounts while playback is running and an analysis is ready. */
  import type { TrackAnalysis } from "../../lib/player/envelope";
  import { glitchAmount } from "../../lib/player/glitch";

  interface Props {
    src: string;
    analysis: TrackAnalysis | null;
    playing: boolean;
    position: number;
    duration: number;
    enabled: boolean;
  }

  let { src, analysis, playing, position, duration, enabled }: Props = $props();

  let canvas = $state<HTMLCanvasElement>();
  const active = $derived(enabled && playing && Boolean(src) && Boolean(analysis));

  let lastPos = 0;
  let lastPosAt = 0;
  $effect(() => {
    lastPos = position;
    lastPosAt = performance.now();
  });

  const VERTEX = `
    attribute vec2 position;
    void main() { gl_Position = vec4(position, 0.0, 1.0); }
  `;
  const FRAGMENT = `
    precision mediump float;
    uniform sampler2D uTex;
    uniform float uAmount;
    uniform float uTime;
    uniform float uSplit;
    uniform float uShift;
    uniform float uDpr;
    uniform vec2 uSize;
    uniform vec2 uUvScale;
    uniform vec2 uUvOffset;

    vec4 sampleAt(vec2 pos) {
      if (pos.x < 0.0 || pos.y < 0.0 || pos.x > uSize.x || pos.y > uSize.y) return vec4(0.0);
      vec2 uv = (pos / uSize) * uUvScale + uUvOffset;
      return texture2D(uTex, clamp(uv, 0.0, 1.0));
    }

    void main() {
      vec2 pos = gl_FragCoord.xy;
      vec2 baseUv = (pos / uSize) * uUvScale + uUvOffset;
      if (uAmount <= 0.0) { gl_FragColor = texture2D(uTex, baseUv); return; }
      float yCss = (uSize.y - pos.y) / uDpr;
      float band = floor(yCss / 22.0);
      float noise = fract(sin(band * 91.7 + floor(uTime * 10.0) * 37.3) * 43758.5453);
      float moved = noise > 0.7 ? (noise - 0.7) / 0.3 : 0.0;
      float direction = noise > 0.85 ? -1.0 : 1.0;
      float shiftPx = moved * direction * uShift * uAmount * uDpr;
      float splitPx = uSplit * uAmount * uDpr;
      vec2 point = vec2(pos.x + shiftPx, pos.y);
      vec4 red = sampleAt(point + vec2(splitPx, 0.0));
      vec4 green = sampleAt(point);
      vec4 blue = sampleAt(point - vec2(splitPx, 0.0));
      vec4 color = vec4(red.r, green.g, blue.b, max(max(red.a, green.a), blue.a));
      float lines = 1.0 - 0.14 * uAmount * step(0.5, fract(yCss / 3.0));
      color.rgb *= lines;
      gl_FragColor = color;
    }
  `;

  function compile(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  $effect(() => {
    if (!active) return;
    const el = canvas;
    if (!el) return;
    const gl = el.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: "low-power" });
    if (!gl) return;
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    if (!vs || !fs) return;
    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, "position");
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const uAmount = uniform("uAmount");
    const uTime = uniform("uTime");
    const uSplit = uniform("uSplit");
    const uShift = uniform("uShift");
    const uDpr = uniform("uDpr");
    const uSize = uniform("uSize");
    const uUvScale = uniform("uUvScale");
    const uUvOffset = uniform("uUvOffset");
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

    let imageReady = false;
    let imageWidth = 1;
    let imageHeight = 1;
    const image = new Image();
    image.onload = () => {
      if (!gl.isContextLost()) {
        imageWidth = image.naturalWidth || 1;
        imageHeight = image.naturalHeight || 1;
        try {
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
          imageReady = true;
        } catch { imageReady = false; }
      }
    };
    image.crossOrigin = "anonymous";
    image.src = src;

    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let raf = 0;
    let lastDraw = 0;
    let shown = 0;
    let cancelled = false;

    const draw = (now: number) => {
      const cssW = el.clientWidth;
      const cssH = el.clientHeight;
      if (!cssW || !cssH) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const bw = Math.max(1, Math.round(cssW * dpr));
      const bh = Math.max(1, Math.round(cssH * dpr));
      if (el.width !== bw) el.width = bw;
      if (el.height !== bh) el.height = bh;
      gl.viewport(0, 0, bw, bh);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!imageReady) return;
      const estimated = lastPos + Math.max(0, Math.min(0.6, (now - lastPosAt) / 1000));
      const progress = duration > 0 ? Math.max(0, Math.min(1, estimated / duration)) : 0;
      const target = glitchAmount(analysis, progress);
      shown += (target - shown) * (target > shown ? 0.45 : 0.16);
      if (Math.abs(target - shown) < 0.001) shown = target;
      const canvasAspect = cssW / cssH;
      const imageAspect = imageWidth / imageHeight;
      const scaleX = imageAspect > canvasAspect ? canvasAspect / imageAspect : 1;
      const scaleY = imageAspect > canvasAspect ? 1 : imageAspect / canvasAspect;
      gl.useProgram(program);
      gl.uniform1f(uAmount, shown);
      gl.uniform1f(uTime, reduced.matches ? 0 : (now / 1000) % 600);
      gl.uniform1f(uSplit, 7);
      gl.uniform1f(uShift, 26);
      gl.uniform1f(uDpr, dpr);
      gl.uniform2f(uSize, bw, bh);
      gl.uniform2f(uUvScale, scaleX, scaleY);
      gl.uniform2f(uUvOffset, (1 - scaleX) / 2, (1 - scaleY) / 2);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const frame = (now: number) => {
      raf = 0;
      if (cancelled || document.hidden) return;
      if (now - lastDraw >= 32) {
        draw(now);
        lastDraw = now;
      }
      raf = requestAnimationFrame(frame);
    };
    const onVisibility = () => {
      if (!document.hidden && !raf && !cancelled) {
        lastPosAt = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    raf = requestAnimationFrame(frame);

    return () => {
      cancelled = true;
      if (raf) cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisibility);
      try {
        gl.deleteTexture(texture);
        gl.deleteBuffer(buffer);
        gl.deleteProgram(program);
      } catch { /* context already gone */ }
    };
  });
</script>

{#if active}
  <canvas bind:this={canvas} class="glitch-art" aria-hidden="true"></canvas>
{/if}
