/* Neural-noise player backgrounds.
 *
 * A generative CPPN (compositional pattern-producing network) drawn in a fragment shader for
 * the compact bar (#player) and the fullscreen panel (#player-full .pf-panel), tinted from the
 * current cover's palette. It is a vanilla WebGL port of motion-core's NeuralNoise scene so the
 * look matches it exactly:
 *
 *   MIT License
 *   Copyright (c) 2025 Marek Jóźwiak
 *   (https://github.com/motion-core/motion-core, packages/motion-core/src/lib/components/neural-noise)
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software
 * and associated documentation files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use, copy, modify, merge, publish,
 * distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following conditions: the above copyright
 * notice and this permission notice shall be included in all copies or substantial portions of
 * the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
 *
 * No dependencies, no build step. Both surfaces share one palette cache. Rendering pauses when
 * the surface is hidden or offscreen and freezes to a static frame under prefers-reduced-motion.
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

  /* The CPPN network is motion-core's, unchanged; only the output is recoloured into the cover's
     base → mid → accent gradient, keeping the generator's own luminance structure and a little
     of its channel variation. */
  const FRAGMENT = `
    #ifdef GL_ES
    precision highp float;
    #endif
    uniform float uTime;
    uniform vec2 uResolution;
    uniform vec3 uBase;
    uniform vec3 uMid;
    uniform vec3 uAccent;
    varying vec2 vUv;

    vec4 buf[8];

    vec4 sigmoid(vec4 x) {
      return 1. / (1. + exp(-x));
    }

    vec4 cppn_fn(vec2 coordinate, float in0, float in1, float in2) {
      buf[6] = vec4(coordinate.x, coordinate.y, 0.394833 + in0, 0.36 + in1);
      buf[7] = vec4(0.14 + in2, sqrt(coordinate.x * coordinate.x + coordinate.y * coordinate.y), 0., 0.);

      buf[0] = mat4(vec4(6.540426, -3.612603, 0.759088, -1.136130), vec4(2.458271, 3.166036, 0.861174, 1.084861), vec4(-5.767454, -5.380386, 1.645391, -4.774287), vec4(5.528117, -5.542865, -0.909253, 3.251348)) * buf[6] + mat4(vec4(2.061491, -5.722911, 3.975766, 1.313651), vec4(-0.583046, 0.583926, -1.766196, -6.049330), vec4(0.000000, 0.000000, 0.000000, 0.000000), vec4(0.000000, 0.000000, 0.000000, -0.979990)) * buf[7] + vec4(1.253282, 1.124391, -1.796998, 3.539383);
      buf[1] = mat4(vec4(-3.979783, -6.061274, 1.429133, -4.909088), vec4(0.863146, 1.743291, 6.246279, 1.610654), vec4(2.494139, -3.501204, 1.645448, 4.961241), vec4(2.743589, 8.209261, 0.285961, -1.165539)) * buf[6] + mat4(vec4(5.587056, -12.081923, 0.472623, 15.870829), vec4(2.987511, 3.129433, -1.646950, -0.997152), vec4(0.000000, 0.000000, 0.000000, 0.000000), vec4(0.000000, 0.000000, 1.342039, 0.000000)) * buf[7] + vec4(-5.026926, -6.573602, -0.881249, 3.013238);
      buf[0] = sigmoid(buf[0]);
      buf[1] = sigmoid(buf[1]);

      buf[2] = mat4(vec4(-15.219568, 8.095543, -1.079261, -1.938198), vec4(-5.951362, 5.808604, 2.639378, 0.299649), vec4(-7.314523, 7.924815, 4.204860, 5.570548), vec4(5.389631, 8.979051, -1.914519, -0.494928)) * buf[6] + mat4(vec4(-11.967154, -11.608155, 6.991450, 10.966565), vec4(2.070100, -6.263192, -1.705036, -0.667190), vec4(0.523107, -0.459430, 0.000000, 0.000000), vec4(0.284982, 0.000000, 0.000000, 0.000000)) * buf[7] + vec4(-4.171640, -1.932802, -5.524558, -3.640119);
      buf[3] = mat4(vec4(2.365542, -13.738922, 2.498075, 3.233465), vec4(0.643007, 11.925601, 1.914105, 0.599957), vec4(-1.221195, 4.480722, 1.473398, 3.153624), vec4(5.003925, 13.000481, 3.758183, -4.556190)) * buf[6] + mat4(vec4(-0.394945, 7.675101, -3.142568, 5.357695), vec4(0.639362, 3.714393, -0.810838, -0.391749), vec4(-0.464944, 0.000000, 0.000000, 0.000000), vec4(-0.389630, 0.000000, 0.000000, 0.000000)) * buf[7] + vec4(-0.114427, -21.621881, 0.701516, 1.232972);
      buf[2] = sigmoid(buf[2]);
      buf[3] = sigmoid(buf[3]);

      buf[4] = mat4(vec4(5.214916, -7.183024, 1.469022, 2.659262), vec4(-5.601878, -25.359100, 5.252814, -0.655123), vec4(-10.577590, 24.426087, 21.102104, 37.546658), vec4(4.065813, -1.962523, 2.345880, -1.372816)) * buf[0] + mat4(vec4(-17.652600, -10.507558, 2.258741, 13.903974), vec4(7.151527, -502.754430, -12.642513, 1.491614), vec4(-10.983244, 21.518553, -9.701768, -0.763599), vec4(5.383626, 1.481954, -4.191162, -3.894631)) * buf[1] + mat4(vec4(12.664431, -15.129719, 2.151841, 1.795598), vec4(-30.483650, -1.834536, 1.454253, -1.111877), vec4(19.872723, -7.337935, -42.221286, -98.527090), vec4(7.216338, -2.263902, -2.272176, -36.142323)) * buf[2] + mat4(vec4(-16.298317, 3.547200, -0.431612, -9.444417), vec4(57.930017, -34.999026, 14.952836, -4.153475), vec4(-0.074703, -3.865648, -8.190795, 3.152397), vec4(-12.559385, -7.077619, 1.490437, -0.821154)) * buf[3] + vec4(-7.679140, 15.927437, 1.320773, -1.668611);
      buf[5] = mat4(vec4(-2.091698, -0.372762, -3.770383, -21.367174), vec4(-5.697247, -9.359080, 0.925290, 8.825610), vec4(11.100940, -22.348068, 13.625772, -18.693201), vec4(-0.342905, -3.990560, -2.462611, -0.450335)) * buf[0] + mat4(vec4(6.687929, -4.366184, -6.303765, -3.868115), vec4(1.546285, 6.548891, 0.998681, -0.083997), vec4(5.279798, -2.218040, 3.712769, -0.298296), vec4(-5.797390, 10.134961, -2.544084, -5.965605)) * buf[1] + mat4(vec4(-2.513259, -5.240878, -0.942249, -0.162853), vec4(0.203108, 0.537381, 5.827728, -1.302477), vec4(-1.326992, 2.011129, -6.243599, -3.728635), vec4(-13.562562, 9.115861, -0.917375, -3.623510)) * buf[2] + mat4(vec4(-8.645013, 6.554667, -6.261104, -5.593337), vec4(-0.577831, -1.077275, 37.875883, 5.736769), vec4(13.370495, 3.714665, 7.145225, -4.595878), vec4(2.719207, 3.602191, -5.682993, -2.365346)) * buf[3] + vec4(-5.900081, -3.887117, 0.552824, 8.595030);
      buf[4] = sigmoid(buf[4]);
      buf[5] = sigmoid(buf[5]);

      buf[6] = mat4(vec4(-1.611020, 2.387368, 1.467523, 0.209175), vec4(-28.793737, -7.139095, 0.567920, 4.656581), vec4(-10.948610, 39.662380, 0.743185, -10.095605), vec4(-1.494739, -1.548395, 0.730132, 2.168768)) * buf[0] + mat4(vec4(3.254775, 21.489103, -2.064689, -3.310059), vec4(-3.731663, -3.379216, -7.223193, -0.236858), vec4(13.334908, 0.791601, 6.748804, 4.633943), vec4(-5.918355, -17.471011, -5.732809, -1.645197)) * buf[1] + mat4(vec4(0.181934, -7.536463, -7.213122, -4.152557), vec4(-3.522382, -0.123593, -1.281234, 1.253653), vec4(9.745018, -22.853785, 2.062431, 0.099892), vec4(-4.319631, -17.730087, 1.787673, 5.302670)) * buf[2] + mat4(vec4(-6.545563, -15.790176, -7.403832, -5.832917), vec4(-43.591583, 28.551912, -16.001610, 18.847280), vec4(3.016699, 7.739835, 1.979384, 8.657522), vec4(-5.023757, -4.450633, -4.476800, -5.501044)) * buf[3] + mat4(vec4(1.698556, -67.435978, 6.897715, 1.900483), vec4(1.868035, 3.698088, 2.523111, 3.338005), vec4(11.158006, 1.762130, 3.292240, 8.073157), vec4(-4.256034, -306.180312, 8.581904, -18.178676)) * buf[4] + mat4(vec4(1.437698, -4.832095, 3.853480, -6.348217), vec4(1.354331, -1.264004, 9.932754, 3.113412), vec4(-5.294902, -0.949709, 0.128142, 3.326965), vec4(29.735424, -4.918278, 6.104408, 4.350323)) * buf[5] + vec4(7.445287, 12.161633, -3.770339, -4.775214);
      buf[7] = mat4(vec4(-8.265602, -4.702702, 5.098234, 0.606081), vec4(7.655864, -17.159490, 16.519390, -8.884479), vec4(-4.036479, -2.394687, -3.608247, -1.986653), vec4(-2.216774, -1.813565, -5.975987, 4.884645)) * buf[0] + mat4(vec4(5.393409, 3.507655, -2.819113, -2.702897), vec4(-6.749723, -0.278449, 1.495870, -5.051714), vec4(13.122226, 16.734630, -2.939748, -4.101023), vec4(-15.382187, -5.030483, -6.259933, 1.546973)) * buf[1] + mat4(vec4(5.272034, -0.940116, -5.171144, 4.755022), vec4(5.474831, 5.508097, 1.742591, -2.596731), vec4(3.100543, 0.163426, -104.563410, 16.949184), vec4(-5.540225, -2.392001, 3.835010, -1.936425)) * buf[2] + mat4(vec4(-6.321256, 1.794612, -13.604192, -3.806052), vec4(6.658346, 31.911177, 25.164474, 92.172378), vec4(12.297573, 4.150304, -0.731440, 6.768467), vec4(-5.563958, 4.034772, 5.827125, 0.565392)) * buf[3] + mat4(vec4(3.499244, -196.268100, -9.777457, 2.814263), vec4(3.480650, -3.184635, 5.443009, 5.180422), vec4(-2.858783, 15.585794, 1.286396, 2.025228), vec4(-71.252710, -62.441242, -9.509550, 0.506703)) * buf[4] + mat4(vec4(-12.229053, -10.800056, -7.347415, 4.390294), vec4(10.782412, 5.633738, 0.281580, -4.734872), vec4(-13.422884, -7.039391, 5.862442, 6.936266), vec4(-0.016766, 8.918980, 2.978114, 5.150952)) * buf[5] + vec4(2.241527, -6.705987, -0.988610, -3.351508);
      buf[6] = sigmoid(buf[6]);
      buf[7] = sigmoid(buf[7]);

      buf[0] = mat4(vec4(1.679426, 1.381747, 2.962545, 0.000000), vec4(-1.883441, -1.480694, -3.592452, 0.276962), vec4(-1.750944, -1.091806, -2.313352, 0.000000), vec4(0.266223, 1.434674, 0.441785, 0.000000)) * buf[0] + mat4(vec4(-0.629910, -1.612272, -0.770600, 0.000000), vec4(0.178290, 0.183002, 1.512083, 0.000000), vec4(-2.965440, -2.581994, -4.900105, 0.000000), vec4(0.855587, 1.186808, 2.517632, 0.000000)) * buf[1] + mat4(vec4(-1.258437, -1.055216, -2.168840, -0.780865), vec4(-0.720022, -0.526660, -1.438251, 0.000000), vec4(0.153453, 0.151961, 0.272854, -0.783078), vec4(1.587162, 0.886194, 0.363603, 0.000000)) * buf[2] + mat4(vec4(-1.559180, -0.711704, -4.351660, 0.012176), vec4(-22.641187, -18.831468, -41.954372, 0.000000), vec4(0.637920, 0.547065, 2.189343, -1.299702), vec4(-1.548989, -1.307593, -1.193073, 0.000000)) * buf[3] + mat4(vec4(-0.492521, 0.552633, -1.561702, 1.183937), vec4(0.956093, 0.221101, 1.640221, 1.199880), vec4(-1.056071, -2.664828, 0.863986, 0.000000), vec4(1.182598, 0.650587, 3.406331, 0.000000)) * buf[4] + mat4(vec4(0.354467, 0.329379, -0.537564, 1.214906), vec4(0.918448, -0.481778, -1.061483, -1.274231), vec4(2.796453, 1.000196, 4.684665, 0.000000), vec4(0.130426, 1.112316, 1.408710, 0.000000)) * buf[5] + mat4(vec4(-0.834081, -1.403319, -4.104067, 0.000000), vec4(3.166436, 2.638297, 4.957615, 0.831465), vec4(-3.172471, -3.204905, -5.549295, 0.320019), vec4(-1.903405, -2.249092, -5.301307, 0.000000)) * buf[6] + mat4(vec4(1.520384, -1.100839, 4.315299, 0.785230), vec4(1.521056, 1.265135, 2.683903, 0.000000), vec4(2.978947, 2.379847, 5.234726, 0.000000), vec4(2.227042, 1.575676, 3.802864, 0.879809)) * buf[7] + vec4(-2.903960, -3.617148, 1.865247, 0.000000);
      buf[0] = sigmoid(buf[0]);

      return vec4(buf[0].xyz, 1.0);
    }

    void main() {
      vec2 uv = vUv * 2.0 - 1.0;
      uv.y *= -1.0;

      vec4 color = cppn_fn(uv, 0.1 * sin(0.3 * uTime), 0.1 * sin(0.69 * uTime), 0.1 * sin(0.44 * uTime));

      float l = dot(color.rgb, vec3(0.299, 0.587, 0.114));
      vec3 tint = mix(uBase, uMid, smoothstep(0.18, 0.52, l));
      tint = mix(tint, uAccent, smoothstep(0.52, 0.9, l));
      tint += (color.rgb - l) * 0.3;
      gl_FragColor = vec4(clamp(tint, 0.0, 1.0), 1.0);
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
    let inView = true;
    let raf = 0;
    let previous = 0;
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
      return !destroyed && active && inView && !document.hidden && !reduced;
    }

    function setUniforms() {
      if (!renderer) return;
      const { gl } = renderer;
      gl.uniform3f(renderer.uBase, palette.base[0], palette.base[1], palette.base[2]);
      gl.uniform3f(renderer.uMid, palette.mid[0], palette.mid[1], palette.mid[2]);
      gl.uniform3f(renderer.uAccent, palette.accent[0], palette.accent[1], palette.accent[2]);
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

    function frame(now) {
      raf = 0;
      if (!shouldRun()) return;
      if (!previous) previous = now;
      const delta = Math.min(0.05, Math.max(0, (now - previous) / 1000));
      previous = now;
      clock += delta;
      if (!draw(clock)) return;
      raf = window.requestAnimationFrame(frame);
    }

    function sync() {
      if (destroyed) return;
      if (shouldRun()) {
        if (!raf) { previous = 0; raf = window.requestAnimationFrame(frame); }
      } else {
        if (raf) { window.cancelAnimationFrame(raf); raf = 0; }
        // Reduced motion: one static frame at the current point of the loop.
        if (active && inView && !document.hidden && reduced) draw(0);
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

  const api = { apply, release, paletteFor, fallbackPalette };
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
        if (barCanvas) apply(barCanvas, {
          url: art.url, title: art.title, image: img,
          active: !!(bar && bar.classList.contains("on"))
        });
        if (fullCanvas) apply(fullCanvas, {
          url: art.url, title: art.title, image: img,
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
