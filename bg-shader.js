// ---------------------------------------------------------------------------
// Card backgrounds as shaders. The card page's theme carries a token
// "bg=<style>@<speed>" (see applyTheme in view.html); this file draws that
// style from the card's own colors. The app draws the same styles with the
// same math in Metal (Effects/ThemeBackgroundShaders.metal), so a card looks
// the same on the sender's phone and on the page.
//
//   style  drift (the CSS circles, not drawn here) | mesh | aurora | silk | plain
//   speed  0 = still, 0.25…2 = slower…faster (1 = normal)
//
// Cheap on purpose: the shapes are soft, so it renders at most ~360 px on the
// long side and the browser scales it up; 30 fps; stops when the tab is hidden,
// while the full-screen viewer covers it, and under Reduce Motion (one still
// frame). No WebGL, or a lost context: returns false and the page keeps its
// CSS circles.
// ---------------------------------------------------------------------------

export const STYLES = ['drift', 'mesh', 'aurora', 'silk', 'plain'];

const VERT = 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}';

// Shared: hash noise, value noise, fbm, and a little dither so the gradients
// don't band when scaled up.
const COMMON = `
precision mediump float;
uniform vec2 u_res; uniform float u_t;
uniform vec3 u_c1; uniform vec3 u_c2; uniform vec3 u_c3; uniform vec3 u_bg;
float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(h21(i), h21(i + vec2(1., 0.)), f.x), mix(h21(i + vec2(0., 1.)), h21(i + vec2(1., 1.)), f.x), f.y); }
float fbm(vec2 p){ float v = 0., a = .5; for(int i = 0; i < 4; i++){ v += a * vnoise(p); p = p * 2.03 + 17.1; a *= .5; } return v; }
vec3 finish(vec3 c){ return c + (h21(gl_FragCoord.xy + u_t) - .5) / 255.; }
`;

// Each style keeps the theme colors at most ~70% over the background, like
// the CSS circles, so white text on the card stays readable.
const FRAG = {
  // Four soft colour points drifting on slow Lissajous paths, blended by distance.
  mesh: COMMON + `
void main(){
  vec2 uv = gl_FragCoord.xy / u_res; float asp = u_res.x / u_res.y; vec2 q = vec2(uv.x * asp, uv.y);
  float t = u_t * .12;
  vec2 p1 = vec2(.25 * asp + .18 * asp * sin(t * 1.1), .75 + .16 * cos(t * .9));
  vec2 p2 = vec2(.80 * asp + .15 * asp * cos(t * .8), .30 + .18 * sin(t * 1.3));
  vec2 p3 = vec2(.55 * asp + .22 * asp * sin(t * .7 + 2.), .55 + .22 * cos(t * 1.1 + 1.));
  vec2 p4 = vec2(.10 * asp + .12 * asp * cos(t * 1.2 + 4.), .15 + .12 * sin(t * .6 + 3.));
  float w1 = 1. / pow(distance(q, p1) + .15, 2.5), w2 = 1. / pow(distance(q, p2) + .15, 2.5);
  float w3 = .7 / pow(distance(q, p3) + .2, 2.5), w4 = 1.2 / pow(distance(q, p4) + .15, 2.5);
  vec3 c = (u_c1 * w1 + u_c2 * w2 + u_c3 * w3 + u_bg * w4) / (w1 + w2 + w3 + w4);
  gl_FragColor = vec4(finish(mix(u_bg, c, .7)), 1.);
}`,
  // Curtains of light across the top half, swaying, primary to secondary.
  aurora: COMMON + `
void main(){
  vec2 uv = gl_FragCoord.xy / u_res; float t = u_t * .08;
  vec3 c = u_bg;
  for(int i = 0; i < 3; i++){
    float fi = float(i);
    float y = .62 + .1 * fi - .08 + .14 * (fbm(vec2(uv.x * 1.6 + fi * 3.1, t + fi)) - .5) * 2.;
    float band = exp(-pow((uv.y - y) * (7. + fi * 2.), 2.));
    float rays = .65 + .35 * vnoise(vec2(uv.x * 14. + t * 6. + fi * 9., uv.y * 2.));
    vec3 col = mix(u_c1, u_c2, smoothstep(.1, .9, uv.x + .2 * sin(t + fi)));
    if(i == 2) col = mix(col, u_c3, .5);
    c = mix(c, col, band * rays * (.62 - fi * .12));
  }
  // A low glow of the secondary along the bottom edge.
  c = mix(c, u_c2, .28 * smoothstep(.45, 0., uv.y));
  gl_FragColor = vec4(finish(c), 1.);
}`,
  // Domain-warped noise: slow folds of fabric in the three theme colours.
  silk: COMMON + `
void main(){
  vec2 uv = gl_FragCoord.xy / u_res; float asp = u_res.x / u_res.y; vec2 q = vec2(uv.x * asp, uv.y) * 1.6;
  float t = u_t * .05;
  vec2 a = vec2(fbm(q + t), fbm(q + vec2(5.2, 1.3) - t));
  vec2 b = vec2(fbm(q + 3. * a + vec2(1.7, 9.2) + t * 1.5), fbm(q + 3. * a + vec2(8.3, 2.8)));
  float f = fbm(q + 3. * b);
  vec3 c = mix(u_c1, u_c2, clamp(f * f * 2.2, 0., 1.));
  c = mix(c, u_c3, clamp(length(b) * .45 - .15, 0., .55));
  float shade = smoothstep(.15, .85, f);
  gl_FragColor = vec4(finish(mix(u_bg, c, .25 + .45 * shade)), 1.);
}`
};

/** "bg=mesh@0.5" (or a missing token) as { style, speed }. */
export function parseBackground(token) {
  const m = /^bg=([a-z]+)(?:@([0-9.]+))?$/.exec(token || '');
  const style = m && STYLES.includes(m[1]) ? m[1] : 'drift';
  let speed = m && m[2] != null ? parseFloat(m[2]) : 1;
  if (!isFinite(speed)) speed = 1;
  return { style, speed: Math.max(0, Math.min(2, speed)) };
}

/**
 * Draws `style` into `canvas` (a fixed, full-page element). Colors are
 * [r,g,b] 0…255. Returns a controller, or null when the style isn't a shader
 * or WebGL isn't there.
 */
export function startBackground(canvas, { style, speed, colors, still }) {
  if (!FRAG[style]) return null;
  let gl = null;
  try { gl = canvas.getContext('webgl', { antialias: false, depth: false, alpha: false, powerPreference: 'low-power', preserveDrawingBuffer: false }); } catch (e) {}
  if (!gl) return null;

  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null; };
  const vs = sh(gl.VERTEX_SHADER, VERT), fs = sh(gl.FRAGMENT_SHADER, FRAG[style]);
  if (!vs || !fs) return null;
  const prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'p');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const U = (n) => gl.getUniformLocation(prog, n);
  const uRes = U('u_res'), uT = U('u_t');
  const rgb = (c) => c.map((v) => v / 255);
  gl.uniform3fv(U('u_c1'), rgb(colors.primary));
  gl.uniform3fv(U('u_c2'), rgb(colors.secondary));
  gl.uniform3fv(U('u_c3'), rgb(colors.accent));
  gl.uniform3fv(U('u_bg'), rgb(colors.background));

  const MAX = 360;
  function size() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    const k = Math.min(1, MAX / Math.max(w, h));
    const W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; gl.viewport(0, 0, W, H); }
    gl.uniform2f(uRes, W, H);
  }
  // A still background is a fixed moment, the same one every visit; motion
  // starts there too, so turning motion off never jumps to another picture.
  const T0 = 20;
  let clock = T0, last = 0, raf = 0, lost = false, paused = false;
  function draw() { size(); gl.uniform1f(uT, clock); gl.drawArrays(gl.TRIANGLES, 0, 3); }
  const moving = () => !still && speed > 0 && !paused && !lost && !document.hidden;
  function frame(now) {
    raf = 0;
    if (!moving()) return;
    if (now - last >= 33) {
      clock += Math.min(now - last, 100) / 1000 * speed * (last ? 1 : 0);
      last = now;
      draw();
    }
    raf = requestAnimationFrame(frame);
  }
  function kick() { if (!raf && moving()) { last = 0; raf = requestAnimationFrame(frame); } }

  draw();
  canvas.classList.add('on');
  kick();
  const onResize = () => { if (!lost) { draw(); } };
  addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', kick);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; canvas.classList.remove('on'); });
  canvas.addEventListener('webglcontextrestored', () => { lost = false; });

  return {
    pause(v) { paused = !!v; if (!paused) kick(); }
  };
}
