/* Cover-tinted plasma for the compact and fullscreen players.
 * Both surfaces share a palette cache. Rendering pauses when hidden or offscreen
 * and freezes to a static frame under prefers-reduced-motion.
 */
(function () {
  "use strict";

  const VERTEX = `
    attribute vec2 position;
    varying vec2 vUv;
    void main() {
      vUv = position * 0.5 + 0.5;
      gl_Position = vec4(position, 0.0, 1.0);
    }
  `;

  // Two gently warped waves and a drifting radial lobe. Dither stays fixed
  // in screen space so it never sparkles or affects the text and artwork.
  const FRAGMENT = `
    precision highp float;
    uniform float uTime;
    uniform vec3 uBase;
    uniform vec3 uMid;
    uniform vec3 uAccent;
    uniform float uDither;
    uniform float uDitherType;
    uniform float uDitherLevels;
    varying vec2 vUv;

    float bayer2(vec2 a) {
      a = floor(a);
      return fract(a.x / 2.0 + a.y * a.y * 0.75);
    }
    float bayer4(vec2 a) { return bayer2(0.5 * a) * 0.25 + bayer2(a); }
    float bayer8(vec2 a) { return bayer4(0.5 * a) * 0.25 + bayer2(a); }
    float ditherThreshold(vec2 p) {
      if (uDitherType > 4.5) return 0.5;
      if (uDitherType > 3.5) {
        return fract(sin(dot(floor(p), vec2(12.9898, 78.233))) * 43758.5453);
      }
      if (uDitherType > 2.5) return 0.5;
      if (uDitherType > 1.5) return bayer8(p);
      if (uDitherType > 0.5) return bayer4(p);
      return bayer2(p);
    }

    void main() {
      vec2 p = (vUv - 0.5) * 4.0;
      float t = uTime * 0.32;
      vec2 bend = sin(p.yx * 1.28 + vec2(t, -t * 0.83));
      vec2 q = p + 0.82 * bend;
      vec2 center = q - vec2(cos(t), sin(t * 0.73));
      float field = 0.5 + 0.21 * sin(q.x * 1.6 + t)
                        + 0.18 * cos(q.y * 1.45 - t)
                        + 0.13 * sin(dot(center, center) * 0.55 - t);
      vec3 tint = mix(uBase, uMid, smoothstep(0.08, 0.55, field));
      tint = mix(tint, uAccent, smoothstep(0.55, 0.98, field));
      float grain = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
      tint += (grain - 0.5) * 0.045;
      if (uDither > 0.5) {
        float t = ditherThreshold(gl_FragCoord.xy);
        if (uDitherLevels < 2.5) {
          float lum = dot(tint, vec3(0.299, 0.587, 0.114));
          float v = lum + (t - 0.5) > 0.5 ? 1.0 : 0.0;
          tint = vec3(v);
        } else {
          float steps = uDitherLevels - 1.0;
          vec3 q = floor(clamp(tint, 0.0, 1.0) * steps + t) / steps;
          tint = q;
        }
      }
      gl_FragColor = vec4(tint, 1.0);
    }
  `;

  function compile(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const info = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error("player-bg shader: " + info);
    }
    return shader;
  }

  const contextGuard = new WeakSet();
  const loseExtensions = new WeakMap();
  const restoreRequested = new WeakSet();

  function releaseContext(canvas, gl) {
    try {
      const ext = gl.getExtension("WEBGL_lose_context");
      if (!ext) return;
      loseExtensions.set(canvas, ext);
      ext.loseContext();
    } catch (_) {}
  }

  function createRenderer(canvas) {
    let gl = null;
    try {
      const options = { alpha: true, antialias: false, depth: false, stencil: false,
        premultipliedAlpha: false, powerPreference: "low-power" };
      if (!contextGuard.has(canvas)) {
        contextGuard.add(canvas);
        canvas.addEventListener("webglcontextlost", event => event.preventDefault());
      }
      gl = canvas.getContext("webgl", options) || canvas.getContext("experimental-webgl", options);
    } catch (_) { gl = null; }
    if (!gl) return null;
    if (gl.isContextLost()) {
      const ext = loseExtensions.get(canvas);
      if (ext && !restoreRequested.has(canvas)) {
        restoreRequested.add(canvas);
        try { ext.restoreContext(); } catch (_) { restoreRequested.delete(canvas); }
      }
      return null;
    }
    let program = null, buffer = null;
    try {
      const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
      const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
      program = gl.createProgram();
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.bindAttribLocation(program, 0, "position");
      gl.linkProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error("player-bg link: " + gl.getProgramInfoLog(program));
      }
    } catch (error) {
      if (typeof console !== "undefined") console.warn(error && error.message || error);
      try { if (program) gl.deleteProgram(program); } catch (_) {}
      releaseContext(canvas, gl);
      return null;
    }
    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(program);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.clearColor(0, 0, 0, 0);
    return {
      gl,
      program,
      buffer,
      uTime: gl.getUniformLocation(program, "uTime"),
      uBase: gl.getUniformLocation(program, "uBase"),
      uMid: gl.getUniformLocation(program, "uMid"),
      uAccent: gl.getUniformLocation(program, "uAccent"),
      uDither: gl.getUniformLocation(program, "uDither"),
      uDitherType: gl.getUniformLocation(program, "uDitherType"),
      uDitherLevels: gl.getUniformLocation(program, "uDitherLevels"),
      destroy() {
        try {
          gl.deleteBuffer(buffer);
          gl.deleteProgram(program);
        } catch (_) {}
        releaseContext(canvas, gl);
      }
    };
  }

  // ------------------------------------------------------------------ palette
  function hashHue(text) {
    let h = 0;
    for (const ch of String(text || "")) h = (h * 31 + ch.charCodeAt(0)) % 360;
    return h;
  }

  function hsl(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const a = s * Math.min(l, 1 - l);
    const f = n => {
      const k = (n + h / 30) % 12;
      return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [f(0), f(8), f(4)];
  }

  function fallbackPalette(title) {
    const h = hashHue(title);
    return {
      base: hsl(h, 0.42, 0.2),
      mid: hsl((h + 24) % 360, 0.44, 0.34),
      accent: hsl((h + 48) % 360, 0.58, 0.56)
    };
  }

  const lum = c => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const sat = c => Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  const clamp01 = v => Math.max(0, Math.min(1, v));

  function rgbToHsl(c) {
    const r = clamp01(c.r), g = clamp01(c.g), b = clamp01(c.b);
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) return { h: 0, s: 0, l };
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return { h: h * 60, s, l };
  }

  /* A theme-agnostic lightness band: dark enough to read on a light panel, light enough not
     to vanish into a dark one. The adjustment happens in HSL so the cover's hue and
     saturation survive: mixing toward white or black turned a saturated sleeve pastel/grey. */
  const BAND = {
    base: [0.14, 0.30],
    mid: [0.36, 0.56],
    accent: [0.50, 0.78]
  };

  function fitBand(c, band) {
    const { h, s, l } = rgbToHsl(c);
    const target = Math.max(band[0], Math.min(band[1], l));
    return hsl(h, s, target);
  }

  function paletteFromPixels(data) {
    const buckets = new Map();
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      let bucket = buckets.get(key);
      if (!bucket) { bucket = { n: 0, r: 0, g: 0, b: 0 }; buckets.set(key, bucket); }
      bucket.n++; bucket.r += r; bucket.g += g; bucket.b += b;
    }
    if (!buckets.size) return null;
    const cols = [...buckets.values()].map(e => ({
      r: e.r / e.n / 255, g: e.g / e.n / 255, b: e.b / e.n / 255, n: e.n
    }));
    let total = 0, maxCount = 0;
    const average = { r: 0, g: 0, b: 0 };
    for (const c of cols) {
      total += c.n;
      if (c.n > maxCount) maxCount = c.n;
      average.r += c.r * c.n; average.g += c.g * c.n; average.b += c.b * c.n;
    }
    average.r /= total; average.g /= total; average.b /= total;

    let dark = cols[0], vivid = cols[0], vividScore = -1;
    for (const c of cols) {
      if (lum(c) < lum(dark)) dark = c;
      // Favour a colour that is both saturated and actually present in the sleeve, rather
      // than simply the brightest bucket (which turned dark saturated covers pastel).
      const score = sat(c) * (0.5 + 0.5 * (c.n / Math.max(1, maxCount)));
      if (score > vividScore) { vividScore = score; vivid = c; }
    }
    const base = fitBand(dark, BAND.base);
    const middle = fitBand(average, BAND.mid);
    const accent = fitBand(vivid, BAND.accent);
    return { base, mid: middle, accent };
  }

  function samplePixels(img) {
    const c = document.createElement("canvas");
    c.width = 32; c.height = 32;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, 32, 32);
    return g.getImageData(0, 0, 32, 32).data;
  }

  const paletteCache = new Map();
  const Tainted = Symbol("tainted");

  function resolveSource(source) {
    try {
      return new URL(source, (typeof document !== "undefined" && document.baseURI) || location.href).href;
    } catch (_) {
      return source;
    }
  }

  function sourceOf(image) {
    if (!image) return "";
    const raw = image.currentSrc || image.src || (image.getAttribute && image.getAttribute("src")) || "";
    return raw ? resolveSource(raw) : "";
  }

  /* The `src` attribute names the image the element is being told to show, which can be the
     next cover while `currentSrc` still points at the previous one. Treat the visible element as
     the sampler for `key` in both cases, but only read pixels once its current source matches;
     otherwise the load listener waits instead of sampling (or re-fetching) the old cover. */
  function intendedSource(image) {
    if (!image) return "";
    const raw = (image.getAttribute && image.getAttribute("src")) || image.src || "";
    return raw ? resolveSource(raw) : "";
  }

  /* Sampled-only cache: a failed sample resolves null and is dropped so the next caller retries,
     and a title-derived fallback is never stored under the URL. A visible cross-origin cover
     can taint the 2D canvas even when its server would allow CORS; retry once through a
     crossorigin Image so artwork still drives the palette when the server permits it. */
  function samplePalette(url, image) {
    const requested = url ? resolveSource(url) : "";
    const current = sourceOf(image);
    const intended = intendedSource(image);
    const useImage = !!image && !!intended &&
      (!requested || requested === intended || requested === current);
    const key = requested || intended || current;
    if (!key) return Promise.resolve(null);
    const cached = paletteCache.get(key);
    if (cached) return cached;
    const pending = new Promise(resolve => {
      const done = pal => resolve(pal || null);
      const sample = img => {
        try { return paletteFromPixels(samplePixels(img)); } catch (_) { return Tainted; }
      };
      const usable = img => img.naturalWidth > 1 && img.naturalHeight > 1;
      const fromFresh = () => {
        const fresh = new Image();
        fresh.crossOrigin = "anonymous";
        fresh.onload = () => {
          const pal = usable(fresh) ? sample(fresh) : null;
          done(pal === Tainted ? null : pal);
        };
        fresh.onerror = () => done(null);
        fresh.src = key;
      };
      const finish = img => {
        if (!usable(img)) { done(null); return; }
        const pal = sample(img);
        if (pal === Tainted) fromFresh();
        else done(pal);
      };
      if (useImage) {
        if (image.complete) {
          if (!usable(image)) { done(null); return; }
          if (sourceOf(image) === key) { finish(image); return; }
          fromFresh();
          return;
        }
        const cleanup = () => {
          image.removeEventListener("load", onLoad);
          image.removeEventListener("error", onError);
        };
        const onLoad = () => {
          cleanup();
          if (sourceOf(image) !== key || !usable(image)) { done(null); return; }
          finish(image);
        };
        const onError = () => { cleanup(); done(null); };
        image.addEventListener("load", onLoad);
        image.addEventListener("error", onError);
        return;
      }
      fromFresh();
    });
    paletteCache.set(key, pending);
    pending.then(pal => {
      if (!pal && paletteCache.get(key) === pending) paletteCache.delete(key);
    });
    if (paletteCache.size > 80) paletteCache.delete(paletteCache.keys().next().value);
    return pending;
  }

  function paletteFor(url, title, image) {
    const fallback = fallbackPalette(title);
    return samplePalette(url, image).then(pal => pal || fallback);
  }

  function hex(c) {
    return "#" + c.map(v => Math.round(clamp01(v) * 255).toString(16).padStart(2, "0")).join("");
  }

  /* The glow IS the shader palette: one published trio for the compact bar, the fullscreen
     panel/page and the page halo, so no second sampler or title fallback can disagree. Each
     controller owns an entry: when the last publisher unmounts or loses its art, the newest
     surviving controller's palette takes over instead of leaving a live surface unlit. */
  let glowOwner = null;
  const glowPublishers = new Map();
  function cssRgb(c) {
    return "rgb(" + Math.round(clamp01(c[0]) * 255) + " " + Math.round(clamp01(c[1]) * 255) + " " + Math.round(clamp01(c[2]) * 255) + ")";
  }
  function writeGlow(palette) {
    const style = document.documentElement.style;
    style.setProperty("--glow-1", cssRgb(palette.accent));
    style.setProperty("--glow-2", cssRgb(palette.mid));
    style.setProperty("--glow-3", cssRgb(palette.base));
  }
  function publishGlow(palette, owner) {
    if (typeof document === "undefined") return;
    glowPublishers.delete(owner);
    glowPublishers.set(owner, palette);
    glowOwner = owner;
    writeGlow(palette);
  }
  function clearGlow(owner) {
    if (typeof document === "undefined") return;
    glowPublishers.delete(owner);
    if (glowOwner !== owner) return;
    glowOwner = null;
    let latest = null;
    for (const entry of glowPublishers) latest = entry;
    if (latest) {
      glowOwner = latest[0];
      writeGlow(latest[1]);
      return;
    }
    const style = document.documentElement.style;
    style.removeProperty("--glow-1");
    style.removeProperty("--glow-2");
    style.removeProperty("--glow-3");
  }

  // ------------------------------------------------------------------ controller
  function makeController(canvas) {
    let renderer = null;
    let rendererFailed = false;
    let palette = fallbackPalette("");
    let active = false;
    let animate = true;
    let dither = false;
    let ditherType = 1;
    let ditherLevels = 4;
    let inView = true;
    let raf = 0;
    let previous = 0;
    let lastDraw = 0;
    let clock = 0;
    let lastUrl = null;
    let lastTitle = null;
    let lastImage = null;
    let lastSource = null;
    let lastLoaded = false;
    let artToken = 0;
    let destroyed = false;
    const owner = {};

    const motion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    let reduced = !!(motion && motion.matches);

    function shouldRun() {
      return !destroyed && active && animate && inView && !document.hidden && !reduced;
    }

    function setUniforms() {
      if (!renderer) return;
      const { gl } = renderer;
      gl.uniform3f(renderer.uBase, palette.base[0], palette.base[1], palette.base[2]);
      gl.uniform3f(renderer.uMid, palette.mid[0], palette.mid[1], palette.mid[2]);
      gl.uniform3f(renderer.uAccent, palette.accent[0], palette.accent[1], palette.accent[2]);
      gl.uniform1f(renderer.uDither, dither ? 1 : 0);
      gl.uniform1f(renderer.uDitherType, ditherType);
      gl.uniform1f(renderer.uDitherLevels, ditherLevels);
    }

    function ensureRenderer() {
      if (renderer || destroyed || rendererFailed) return renderer;
      renderer = createRenderer(canvas);
      if (!renderer && !restoreRequested.has(canvas)) rendererFailed = true;
      return renderer;
    }

    function draw(time) {
      if (!ensureRenderer()) return false;
      const { gl } = renderer;
      const w = Math.max(1, canvas.clientWidth);
      const h = Math.max(1, canvas.clientHeight);
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const bw = Math.max(1, Math.round(w * dpr));
      const bh = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw; canvas.height = bh;
      }
      gl.viewport(0, 0, bw, bh);
      gl.useProgram(renderer.program);
      setUniforms();
      gl.uniform1f(renderer.uTime, time);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    }

    const FRAME_MS = 1000 / 30;

    function frame(now) {
      raf = 0;
      if (!shouldRun()) return;
      if (!previous) previous = now;
      const delta = Math.min(0.05, Math.max(0, (now - previous) / 1000));
      previous = now;
      clock += delta;
      raf = window.requestAnimationFrame(frame);
      // The ambient shader moves slowly: 30 fps reads the same and costs half the GPU work.
      if (now - lastDraw < FRAME_MS - 1) return;
      lastDraw = now;
      if (!draw(clock)) {
        window.cancelAnimationFrame(raf);
        raf = 0;
      }
    }

    function sync() {
      if (destroyed) return;
      if (shouldRun()) {
        if (!raf) { previous = 0; lastDraw = 0; raf = window.requestAnimationFrame(frame); }
      } else {
        if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
        // Paused, reduced motion, or off-screen: paint one static frame and stop.
        if (active && inView && !document.hidden) draw(reduced ? 0 : clock);
      }
    }

    function applyPalette(next, hasArt) {
      palette = next || fallbackPalette(lastTitle || "");
      canvas.dataset.palette = [hex(palette.base), hex(palette.mid), hex(palette.accent)].join(" ");
      if (hasArt) publishGlow(palette, owner);
      else clearGlow(owner);
      if (reduced || !raf) {
        if (active && inView && !document.hidden) draw(clock);
      }
    }

    function setArt(url, title, image) {
      url = url || "";
      title = title || "";
      const img = image || null;
      const hasArt = !!(url || title);
      const source = img ? (img.currentSrc || img.src || "") : "";
      const loaded = !!(img && img.complete && img.naturalWidth > 1);
      if (url === lastUrl && title === lastTitle && img === lastImage &&
          source === lastSource && loaded === lastLoaded) return;
      lastUrl = url; lastTitle = title; lastImage = img;
      lastSource = source; lastLoaded = loaded;
      const token = ++artToken;
      const fallback = fallbackPalette(title);
      applyPalette(fallback, hasArt);
      paletteFor(url, title, image).then(pal => {
        if (destroyed || token !== artToken) return;
        // The same props can be re-sent after a slow image finished loading (e.g. when the
        // surface toggles active); record the loaded source/state so that update is a no-op
        // rather than a fallback flash before the cached sampled palette lands.
        lastSource = img ? (img.currentSrc || img.src || "") : "";
        lastLoaded = !!(img && img.complete && img.naturalWidth > 1);
        applyPalette(pal, hasArt);
      });
    }

    function setActive(next) {
      next = !!next;
      if (active === next) return;
      active = next;
      sync();
    }

    function setAnimate(next) {
      next = !!next;
      if (animate === next) return;
      animate = next;
      sync();
    }

    function onVisibility() { sync(); }
    document.addEventListener("visibilitychange", onVisibility);

    function onContextRestored() {
      restoreRequested.delete(canvas);
      rendererFailed = false;
      renderer = null;
      sync();
    }
    canvas.addEventListener("webglcontextrestored", onContextRestored);

    function onMotionChange(event) {
      reduced = !!event.matches;
      if (reduced && raf) { window.cancelAnimationFrame(raf); raf = 0; }
      sync();
    }
    if (motion) {
      if (motion.addEventListener) motion.addEventListener("change", onMotionChange);
      else if (motion.addListener) motion.addListener(onMotionChange);
    }

    let resizeObserver = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        if (destroyed) return;
        if (active && inView && !document.hidden && reduced) draw(clock);
      });
      resizeObserver.observe(canvas);
    }

    let intersectObserver = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectObserver = new IntersectionObserver(entries => {
        const entry = entries[entries.length - 1];
        inView = entry ? entry.isIntersecting : true;
        sync();
      });
      intersectObserver.observe(canvas);
    }

    canvas.dataset.palette = [hex(palette.base), hex(palette.mid), hex(palette.accent)].join(" ");

    return {
      update(options) {
        if (destroyed) return;
        const o = options || {};
        if (o.url !== undefined || o.title !== undefined) setArt(o.url, o.title, o.image);
        if (o.active !== undefined) setActive(o.active);
        if (o.animate !== undefined) setAnimate(o.animate);
        if (o.dither !== undefined || o.ditherType !== undefined || o.ditherLevels !== undefined) {
          const nextDither = o.dither !== undefined ? !!o.dither : dither;
          const nextType = o.ditherType !== undefined ? Number(o.ditherType) || 0 : ditherType;
          const nextLevels = o.ditherLevels !== undefined ? Math.max(2, Number(o.ditherLevels) || 4) : ditherLevels;
          if (nextDither !== dither || nextType !== ditherType || nextLevels !== ditherLevels) {
            dither = nextDither; ditherType = nextType; ditherLevels = nextLevels;
            if (!raf && active && inView && !document.hidden) draw(clock);
            else if (reduced && active && inView && !document.hidden) draw(0);
          }
        }
      },
      setArt,
      setActive,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        if (raf) window.cancelAnimationFrame(raf);
        document.removeEventListener("visibilitychange", onVisibility);
        canvas.removeEventListener("webglcontextrestored", onContextRestored);
        restoreRequested.delete(canvas);
        if (motion) {
          if (motion.removeEventListener) motion.removeEventListener("change", onMotionChange);
          else if (motion.removeListener) motion.removeListener(onMotionChange);
        }
        if (resizeObserver) resizeObserver.disconnect();
        if (intersectObserver) intersectObserver.disconnect();
        if (renderer) { renderer.destroy(); renderer = null; }
        clearGlow(owner);
      }
    };
  }

  const controllers = new WeakMap();

  function apply(canvas, options) {
    if (!canvas) return null;
    let controller = controllers.get(canvas);
    if (!controller) {
      controller = makeController(canvas);
      controllers.set(canvas, controller);
    }
    controller.update(options);
    return controller;
  }

  function release(canvas) {
    const controller = canvas && controllers.get(canvas);
    if (!controller) return;
    controller.destroy();
    controllers.delete(canvas);
  }

  const api = { apply, release, paletteFor, artworkPalette: samplePalette, fallbackPalette };
  if (typeof window !== "undefined") window.PlayerBg = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;

  // ------------------------------------------------------------------ the site's surfaces
  // index.html carries two canvases: #player > canvas.pl-noise and .pf-panel > canvas.pf-noise.
  // Keep their art palette and active state in step with the player's classes.
  if (typeof document !== "undefined" && document.currentScript) {
    const bar = document.getElementById("player");
    const full = document.getElementById("player-full");
    const barCanvas = bar && bar.querySelector(":scope > canvas.pl-noise");
    const fullCanvas = full && full.querySelector(".pf-panel > canvas.pf-noise");
    if (barCanvas || fullCanvas) {
      let art = { url: "", title: "", image: null };
      const sync = image => {
        if (image !== undefined) art.image = image;
        const img = art.image && (art.image.currentSrc || art.image.src) ? art.image : null;
        const playing = document.body.classList.contains("is-playing");
        if (barCanvas) apply(barCanvas, {
          url: art.url, title: art.title, image: img,
          animate: playing,
          active: !!(bar && bar.classList.contains("on"))
        });
        if (fullCanvas) apply(fullCanvas, {
          url: art.url, title: art.title, image: img,
          animate: playing,
          active: !!(full && full.classList.contains("on"))
        });
      };
      api.setArt = function (url, title, image) {
        art = { url: url || "", title: title || "", image: image || null };
        sync(art.image);
      };
      const observer = new MutationObserver(() => sync());
      if (bar) observer.observe(bar, { attributes: true, attributeFilter: ["class"] });
      if (full) observer.observe(full, { attributes: true, attributeFilter: ["class"] });
      sync();
    }
  }
})();
