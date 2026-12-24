import type { Knob } from "./gel";

/** How far a held knob's rim bends its rail, in CSS px. */
const BEND = 11;

// The glass knob, shared by the popups' glass (src/glass.ts) and by KnobGlass below. Needs p in canvas px, y up,
// a dpr and the uniforms here. Everything with an edge is averaged over eight points of each pixel.
export const KNOB_GLSL = `
uniform vec4 knob;    // centre, half size (0: none)
uniform vec4 rail;    // left, half height, width, where the fill ends
uniform vec4 railInk;
uniform vec4 fillInk;
uniform float press;  // 0 the resting white knob .. 1 clear glass

// Distance to a horizontal capsule and its outward normal (zero on the axis).
float capsule(vec2 q, vec2 h, out vec2 n) {
  float r = min(h.x, h.y);
  vec2 v = max(abs(q) - h + r, 0.) * sign(q);
  float l = length(v);
  n = v / max(l, 1e-4);
  return l - r;
}
// The slab's convex bezel on a small lens (Snell at n 1.5): strong at the rim, none at the middle.
vec2 knobBend(float kd, vec2 kn) {
  if (kd >= 0.) return vec2(0.);
  float o1 = 1. - clamp(-kd / min(knob.z, knob.w), 0., 1.), o4 = o1 * o1 * o1 * o1;
  vec3 r = refract(vec3(0., 0., -1.), normalize(vec3(kn * min(o1 * o1 * o1 / pow(max(1. - o4, 1e-3), .75), 4.), 1.)), 1. / 1.5);
  return r.xy / max(-r.z, .2) * ${BEND.toFixed(1)} * dpr * press;
}
vec4 lay(vec4 top, vec4 base) { return top + base * (1. - top.a); }
// Rail, fill, shadow and shine of the held knob, premultiplied, to lay over the glass or the page.
vec4 knobLayer(vec2 p) {
  const vec2 at[8] = vec2[8](vec2(.0625, -.1875), vec2(-.0625, .1875), vec2(.3125, .0625), vec2(-.1875, -.3125),
    vec2(-.3125, .3125), vec2(-.4375, -.0625), vec2(.1875, .4375), vec2(.4375, -.4375));
  vec4 sum = vec4(0.);
  for (int i = 0; i < 8; i++) {
    vec2 q = p + at[i], n, un;
    float d = capsule(q - knob.xy, knob.zw, n);
    float inside = clamp(.5 - d * 2., 0., 1.);
    vec2 r = q + knobBend(d, n);
    float rd = capsule(r - vec2(rail.x + rail.z * .5, knob.y), vec2(rail.z * .5, rail.y), un);
    // The fill ends round, as the rail does.
    float fh = max((rail.w - rail.x) * .5, rail.y);
    float fd = capsule(r - vec2(rail.x + fh, knob.y), vec2(fh, rail.y), un);
    vec4 c = vec4(railInk.rgb, 1.) * railInk.a * clamp(.5 - rd * 8., 0., 1.);
    c = lay(vec4(fillInk.rgb, 1.) * fillInk.a * clamp(.5 - fd * 8., 0., 1.), c);
    float deep = max(-d, 0.) / dpr;
    // A soft shadow outside, a slight one just inside the lower rim: the lens has a body.
    c = lay(vec4(0., 0., 0., (1. - inside) * .22 * exp(-max(d, 0.) / (2.6 * dpr))), c);
    c = lay(vec4(0., 0., 0., inside * press * .10 * exp(-deep / 3.) * max(-n.y, 0.)), c);
    // Lit from above: a bright line along the top, a fainter one below, only a breath on the sides.
    float light = n.y > 0. ? mix(.22, .85, n.y * n.y) : mix(.22, .5, n.y * n.y);
    float shine = .06 + light * exp(-deep / .9) + .16 * exp(-deep / 3.5) * abs(n.y);
    c = lay(vec4(inside * press * min(shine, 1.)), c);
    c = lay(vec4(inside * (1. - press)), c);
    sum += c;
  }
  return sum * .125;
}
`;

/** Space round the rail for the held knob and its shadow, in CSS px. */
const PAD = 18;

/** Draws a held knob where no glass canvas is behind the page: Settings, and Control Center in Solid. */
export class KnobGlass {
  private canvas = document.createElement("canvas");
  private gl = this.canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false });
  private at: Record<string, WebGLUniformLocation | null> = {};

  constructor() {
    const gl = this.gl;
    if (!gl) throw new Error("WebGL2 unavailable");
    const program = gl.createProgram()!;
    for (const [type, source] of [
      [gl.VERTEX_SHADER, "#version 300 es\nin vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }"],
      [gl.FRAGMENT_SHADER, `#version 300 es\nprecision highp float;\nuniform float dpr;\nout vec4 o;\n${KNOB_GLSL}\nvoid main() { o = knobLayer(gl_FragCoord.xy); }`],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    for (const name of ["dpr", "knob", "rail", "railInk", "fillInk", "press"]) this.at[name] = gl.getUniformLocation(program, name);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.canvas.className = "knob-glass";
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.hidden = true;
    document.body.append(this.canvas);
  }

  get lost() { return this.gl!.isContextLost(); }

  hide() { this.canvas.hidden = true; }

  draw(k: Knob) {
    const gl = this.gl!, px = devicePixelRatio, style = this.canvas.style;
    // Whole device pixels, so the canvas is never resampled.
    const x = Math.floor((k.rail[0] - PAD) * px), y = Math.floor((k.y - k.rail[2] / 2 - PAD) * px);
    const w = Math.ceil((k.rail[1] + 2 * PAD) * px) + 1, h = Math.ceil((k.rail[2] + 2 * PAD) * px) + 1;
    if (this.canvas.width !== w) { this.canvas.width = w; style.width = w / px + "px"; }
    if (this.canvas.height !== h) { this.canvas.height = h; style.height = h / px + "px"; }
    style.left = x / px + "px";
    style.top = y / px + "px";
    gl.viewport(0, 0, w, h);
    gl.uniform1f(this.at.dpr, px);
    sendKnob(gl, this.at, k, px, x, y + h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.canvas.hidden = false;
  }
}

/** Sets KNOB_GLSL's uniforms. `left` and `bottom`: the canvas's place on the page in device px. */
export function sendKnob(gl: WebGL2RenderingContext, at: Record<string, WebGLUniformLocation | null>, k: Knob | null, px: number, left: number, bottom: number) {
  gl.uniform4f(at.knob, k ? k.x * px - left : 0, k ? bottom - k.y * px : 0, k ? k.hx * px : 0, k ? k.hy * px : 0);
  if (!k) return;
  gl.uniform4f(at.rail, k.rail[0] * px - left, k.rail[2] * px / 2, k.rail[1] * px, k.fill * px - left);
  gl.uniform4fv(at.railInk, k.ink);
  gl.uniform4fv(at.fillInk, k.fillInk);
  gl.uniform1f(at.press, k.press);
}
