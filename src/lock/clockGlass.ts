// Draws the digits of digits.ts, white or as glass with the look of src/glass.ts: bent, softened background, bright rim.
// The dock's shader knows only rounded boxes. Here each pixel takes its distance from the digit's own line, so edges
// are exact at every height. Draws only when asked.
import { dotWidth, layout, lineWidth, PIECE, pieces, ROUND } from "./digits";

const MOST = 128, DIGITS = 4;
const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;
const FS = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D scene, lines;
uniform vec2 size;      // canvas, device px
uniform vec4 place;     // time's left and top in device px, device px per unit, line width
uniform vec4 digits[${DIGITS}]; // left, right, pieces, -
uniform vec4 colon;     // x, two y, width
uniform vec4 shot;      // the canvas inside the background picture: offset and share
uniform float plain, blurLod, dpr;
out vec4 color;

float roundMax(float a, float b, float r) { vec2 q = vec2(a, b) + r; return min(max(q.x, q.y), 0.) + length(max(q, 0.)) - r; }
vec3 behind(vec2 at) {
  // Several soft samples: one coarse mip level alone shows its squares.
  vec3 sum = vec3(0.);
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996, far = sqrt((float(i) + .5) / 12.) * 15. * dpr;
    sum += textureLod(scene, shot.xy + (at + far * vec2(cos(a), sin(a))) / size * shot.zw, blurLod).rgb;
  }
  return sum / 12.;
}
void main() {
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y), p = (px - place.xy) / place.z;
  float half_ = place.w * .5, d = 1e3, soft = half_ * .35, sum = 0.; vec2 n = vec2(0.);
  for (int g = 0; g < ${DIGITS}; g++) {
    if (p.x < digits[g].x - 10. || p.x > digits[g].y + 10.) continue;
    // Each line has one edge; where lines meet, their glass flows together instead of showing a seam.
    float near = 1e3, line = 0.; vec2 to = vec2(0., 1.);
    for (int i = 0; i < int(digits[g].z); i++) {
      vec4 s = texelFetch(lines, ivec2(i * 3, g), 0), e = texelFetch(lines, ivec2(i * 3 + 1, g), 0);
      float own = texelFetch(lines, ivec2(i * 3 + 2, g), 0).x;
      if (own != line) { float w = exp(-max(near, -half_) / soft); sum += w; n += w * to; d = min(d, near); near = 1e3; line = own; }
      vec2 a = p - s.xy, b = s.zw - s.xy, v = a - b * clamp(dot(a, b) / dot(b, b), 0., 1.);
      float far = length(v), at = far - half_, k = length(e.zw);
      vec2 m = far > 1e-4 ? v / far : vec2(0., 1.);
      if (k > .5) {
        vec2 dir = e.zw / k; float cut = dot(p - e.xy, dir);
        float whole = roundMax(at, cut, k > 1.5 ? .01 : ${ROUND.toFixed(1)});
        m = normalize(mix(m, dir, smoothstep(-.7, .7, (cut - at) / half_)) + 1e-5);
        at = whole;
      }
      if (at < near) { near = at; to = m; }
    }
    float w = exp(-max(near, -half_) / soft); sum += w; n += w * to; d = min(d, near);
  }
  for (int i = 0; i < 2; i++) {
    vec2 v = p - vec2(colon.x, i == 0 ? colon.y : colon.z); float at = length(v) - colon.w * .5;
    float w = exp(-max(at, -half_) / soft); sum += w; n += w * v / max(length(v), 1e-4); d = min(d, at);
  }
  n = length(n) > 1e-4 ? normalize(n) : vec2(0., 1.);
  float edge = d * place.z, inside = clamp(.5 - edge, 0., 1.);
  // A faint outline keeps the digits readable on a white background.
  float shade = .2 * (1. - plain) * smoothstep(2.2 * dpr, 0., edge) + .1 * smoothstep(min(9. * dpr, 10. * place.z), 0., edge);
  if (inside <= 0. && shade < .004) { color = vec4(0.); return; }
  float deep = clamp(soft * log(sum) / half_, 0., 1.), lens = 1. - deep;
  vec3 c = behind(px - n * lens * lens * half_ * place.z * 1.3);
  float light = dot(c, vec3(.2126, .7152, .0722));
  c = mix(vec3(light), c, 1.25);
  c = mix(c, vec3(1.), mix(.36, .97, smoothstep(.34, .72, light)));
  // The rim catches light from the upper left and, weaker, from the lower right.
  float facing = dot(n, normalize(vec2(-.5, -.86)));
  float rim = smoothstep(-2.4 * dpr, -.4 * dpr, edge) * (.2 + .6 * max(facing, 0.) + .34 * max(-facing, 0.));
  float glow = smoothstep(-8. * dpr, 0., edge) * .1;
  c = mix(clamp(c, 0., 1.), vec3(1.), clamp(rim + glow, 0., 1.));
  c = mix(c, vec3(1.), plain);
  float solid = inside * mix(1., .94, plain);
  color = vec4(c * solid, solid + shade * (1. - solid));
}`;

export type ClockShape = { text: string; height: number; /** Device px. */ x: number; y: number; scale: number; /** 0 glass .. 1 white. */ plain: number };

export class ClockGlass {
  private gl: WebGL2RenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private textures: WebGLTexture[];
  private lod = 0;
  private shot = [0, 0, 1, 1];
  private data = new Float32Array(MOST * PIECE * DIGITS);

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) throw new Error("no WebGL");
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, FS]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    for (const k of ["scene", "lines", "size", "place", "digits", "colon", "shot", "plain", "blurLod", "dpr"]) this.u[k] = gl.getUniformLocation(program, k);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const p = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(p);
    gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
    this.textures = [0, 1].map(i => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, i ? gl.NEAREST : gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, i ? gl.NEAREST : gl.LINEAR);
      return t;
    });
    gl.uniform1i(this.u.scene, 0);
    gl.uniform1i(this.u.lines, 1);
  }

  /** The page behind the canvas, `margin` CSS px larger on every side, `share` picture px per CSS px. White digits need none. */
  background(picture: OffscreenCanvas, margin: number, share: number) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    gl.generateMipmap(gl.TEXTURE_2D);
    // About 12 CSS px, whatever the picture's size.
    this.lod = Math.max(0, Math.log2(12 * share));
    const mx = margin * share / picture.width, my = margin * share / picture.height;
    this.shot = [mx, my, 1 - 2 * mx, 1 - 2 * my];
  }

  draw({ text, height, x, y, scale, plain }: ClockShape) {
    const gl = this.gl, { digits, colon, dots } = layout(text, height);
    const spans = new Float32Array(4 * DIGITS);
    digits.forEach((g, i) => {
      const list = pieces(g.n, height).map((v, k) => k % PIECE === 0 || k % PIECE === 2 || k % PIECE === 4 ? v + g.x : v);
      this.data.set(list, i * MOST * PIECE);
      spans.set([g.x, g.x + 108, list.length / PIECE, 0], i * 4);
    });
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, MOST * 3, DIGITS, 0, gl.RGBA, gl.FLOAT, this.data);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.u.size, this.canvas.width, this.canvas.height);
    gl.uniform4f(this.u.place, x, y, scale, lineWidth(height));
    gl.uniform4fv(this.u.digits, spans);
    gl.uniform4f(this.u.colon, colon, dots[0], dots[1], dotWidth(height));
    gl.uniform4fv(this.u.shot, this.shot);
    gl.uniform1f(this.u.plain, plain);
    gl.uniform1f(this.u.blurLod, this.lod);
    gl.uniform1f(this.u.dpr, devicePixelRatio);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  get lost() { return this.gl.isContextLost(); }
  dispose() {
    for (const t of this.textures) this.gl.deleteTexture(t);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
