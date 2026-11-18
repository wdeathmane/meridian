// Atmospheric starfield.
//
// One WebGL draw call of point sprites; twinkle and parallax are computed in the
// shaders, so the CPU does almost nothing per frame. The loop:
//   - stops entirely while the window is hidden or the stars are covered (map view),
//   - measures its own frame time and steps down (fewer stars, then 30 fps, then a
//     still frame) on hardware that cannot keep up,
//   - renders a single still frame when animation is off or reduced motion is on.
// Falls back to a static 2D canvas when WebGL is unavailable.

const LAYERS = [
  // depth drives parallax strength and drift; nearer stars are fewer, larger, brighter
  { count: 520, depth: 0.25, size: [0.7, 1.4], alpha: [0.3, 0.7] },
  { count: 190, depth: 0.6, size: [1.0, 1.9], alpha: [0.4, 0.8] },
  { count: 46, depth: 1.0, size: [1.6, 2.7], alpha: [0.6, 0.95] },
];
const QUALITY = [
  { fraction: 1, fps: 60 },
  { fraction: 0.55, fps: 60 },
  { fraction: 0.55, fps: 30 },
];
const SLOW_FRAME_MS = 24; // sustained average above this steps quality down

const VERT = `
attribute vec2 aPos; attribute vec4 aStar; // size, phase, depth, alpha
uniform vec2 uParallax; uniform float uTime; uniform float uDpr; uniform float uTwinkle;
varying float vAlpha;
void main() {
  float depth = aStar.z;
  vec2 p = aPos + uParallax * depth;
  p.x += uTime * 0.0006 * depth;            // slow lateral drift
  p = mod(p + 1.15, 2.3) - 1.15;            // wrap around the edges
  gl_Position = vec4(p, 0.0, 1.0);
  gl_PointSize = aStar.x * uDpr * 2.0;
  float tw = 0.78 + 0.22 * sin(uTime * (0.35 + 0.5 * fract(aStar.y)) + aStar.y * 6.2831);
  vAlpha = aStar.w * mix(1.0, tw, uTwinkle);
}`;
const FRAG = `
precision mediump float; varying float vAlpha;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float core = smoothstep(1.0, 0.0, d);
  gl_FragColor = vec4(0.93, 0.95, 1.0, 1.0) * vAlpha * core * core;   // soft glow, icy white
}`;

function mulberry32(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildStars() {
  const rand = mulberry32(0x4d455249); // fixed seed: the sky is the same every launch
  const data = [];
  // Interleave layers so that drawing only the first N% keeps the same mix of depths.
  const queue = LAYERS.flatMap((layer) => Array.from({ length: layer.count }, () => layer));
  for (let i = queue.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [queue[i], queue[j]] = [queue[j], queue[i]];
  }
  for (const layer of queue) {
    const lerp = ([a, b]) => a + (b - a) * rand();
    data.push(rand() * 2.3 - 1.15, rand() * 2.3 - 1.15, lerp(layer.size), rand(), layer.depth, lerp(layer.alpha));
  }
  return new Float32Array(data);
}

export class Starfield {
  constructor(canvas) {
    this.canvas = canvas;
    this.mode = 'animated'; // animated | still | off
    this.parallaxOn = true;
    this.covered = false;
    this.quality = 0;
    this.raf = 0;
    this.last = 0;
    this.frameAvg = 16;
    this.samples = 0;
    this.time = 0;
    this.mouse = { x: 0, y: 0 };
    this.offset = { x: 0, y: 0 };
    this.stars = buildStars();
    this.count = this.stars.length / 6;
    this.gl = null;

    this._frame = this._frame.bind(this);
    this._onMove = (e) => {
      this.mouse.x = (e.clientX / window.innerWidth) * 2 - 1;
      this.mouse.y = (e.clientY / window.innerHeight) * 2 - 1;
    };
    this._onResize = () => { this._resize(); this._drawOnce(); };
    this._onVisibility = () => this._sync();

    window.addEventListener('mousemove', this._onMove, { passive: true });
    window.addEventListener('resize', this._onResize);
    document.addEventListener('visibilitychange', this._onVisibility);
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this._stop(); this.gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { this._initGl(); this._sync(); });

    this._initGl();
    this._resize();
    this._sync();
  }

  /** @param {{mode:'animated'|'still'|'off', parallax:boolean, reduceMotion:boolean}} o */
  configure({ mode, parallax, reduceMotion }) {
    const systemReduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.mode = mode === 'animated' && (reduceMotion || systemReduced) ? 'still' : mode;
    this.parallaxOn = parallax && this.mode === 'animated';
    this._sync();
  }

  /** Tell the starfield it is hidden behind opaque content, so it can stop drawing. */
  setCovered(covered) {
    this.covered = covered;
    this._sync();
  }

  get status() {
    return { renderer: this.gl ? 'WebGL' : '2D fallback', quality: this.quality, running: !!this.raf, mode: this.mode };
  }

  // ---------- internals ----------

  _initGl() {
    const gl = this.canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
    if (!gl) return;
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, this.stars, gl.STATIC_DRAW);
    const stride = 6 * 4;
    const aPos = gl.getAttribLocation(program, 'aPos');
    const aStar = gl.getAttribLocation(program, 'aStar');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(aStar);
    gl.vertexAttribPointer(aStar, 4, gl.FLOAT, false, stride, 8);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE); // additive, premultiplied
    gl.clearColor(0, 0, 0, 0);
    this.u = {
      parallax: gl.getUniformLocation(program, 'uParallax'),
      time: gl.getUniformLocation(program, 'uTime'),
      dpr: gl.getUniformLocation(program, 'uDpr'),
      twinkle: gl.getUniformLocation(program, 'uTwinkle'),
    };
    this.gl = gl;
  }

  _resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2); // above 2x the extra pixels are not visible on stars
    const w = Math.round(this.canvas.clientWidth * this.dpr);
    const h = Math.round(this.canvas.clientHeight * this.dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    if (this.gl) this.gl.viewport(0, 0, w, h);
  }

  _sync() {
    const visible = this.mode !== 'off' && !this.covered && !document.hidden;
    this.canvas.style.visibility = this.mode === 'off' ? 'hidden' : 'visible';
    if (visible && this.mode === 'animated' && this.gl) {
      if (!this.raf) {
        this.last = 0;
        this.raf = requestAnimationFrame(this._frame);
      }
    } else {
      this._stop();
      if (visible) this._drawOnce();
    }
  }

  _stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  _frame(now) {
    this.raf = requestAnimationFrame(this._frame);
    const q = QUALITY[this.quality];
    const dt = this.last ? now - this.last : 16;
    // Never draw faster than the tier's rate, even on 120/144 Hz displays: twinkle does not need it.
    if (dt < 1000 / q.fps - 2) return;
    this.last = now;
    this.time += Math.min(dt, 100) / 1000;

    // Ease toward the pointer; a few pixels of travel at most.
    const tx = this.parallaxOn ? -this.mouse.x * 0.012 : 0;
    const ty = this.parallaxOn ? this.mouse.y * 0.012 : 0;
    this.offset.x += (tx - this.offset.x) * 0.06;
    this.offset.y += (ty - this.offset.y) * 0.06;
    this._draw(1);

    // Adapt to the machine: judge a rolling average, not single frames.
    this.frameAvg += (Math.min(dt, 100) - this.frameAvg) * 0.05;
    if (++this.samples > 180) {
      this.samples = 0;
      const budget = q.fps === 30 ? SLOW_FRAME_MS * 2 : SLOW_FRAME_MS;
      if (this.frameAvg > budget) {
        if (this.quality < QUALITY.length - 1) this.quality++;
        else { this.mode = 'still'; this._sync(); } // last resort: a still sky
      }
    }
  }

  _drawOnce() {
    if (this.mode === 'off') return;
    if (this.gl) this._draw(0);
    else this._draw2d();
  }

  _draw(twinkle) {
    const gl = this.gl;
    if (!gl) return;
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(this.u.parallax, this.offset.x, this.offset.y);
    gl.uniform1f(this.u.time, this.time);
    gl.uniform1f(this.u.dpr, this.dpr);
    gl.uniform1f(this.u.twinkle, twinkle);
    gl.drawArrays(gl.POINTS, 0, Math.floor(this.count * QUALITY[this.quality].fraction));
  }

  _draw2d() {
    const c = this.canvas.getContext('2d');
    if (!c) return;
    const { width, height } = this.canvas;
    c.clearRect(0, 0, width, height);
    for (let i = 0; i < this.stars.length; i += 6) {
      c.globalAlpha = this.stars[i + 5];
      c.fillStyle = '#eef2ff';
      c.beginPath();
      c.arc(((this.stars[i] + 1.15) / 2.3) * width, ((this.stars[i + 1] + 1.15) / 2.3) * height, this.stars[i + 2] * this.dpr * 0.6, 0, 6.2832);
      c.fill();
    }
  }
}
