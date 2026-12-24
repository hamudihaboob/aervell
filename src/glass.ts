import { discCount, discPx, discSheet, discSlot } from "./ui/discs";
import { Adaptation, optics, shadeFor, watchOptics } from "./optics";
import { GLASS_LIFT } from "./colour";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { DEFAULTS, type GlassParams } from "./settings-bar";
import { SHADOW } from "./ui/tokens";
import type { Knob } from "./ui/gel";
import { KNOB_GLSL, sendKnob } from "./ui/knobGlass";

const f = (n: number) => n.toFixed(3);
const MAX = 14; // Nine grid tiles, two sliders, an optional error and two footer buttons.

// Our own shader. Since 2026-12-16 its optics follow MacShell (github.com/0-ss/MacShell, dockglass.frag and
// liquidglass.frag, read as reference). Per pill, everything comes from one rounded-rect distance field `d`
// (y up, outward normal `n`):
// - a convex squircle bezel 36 % of the height deep (max 26 px x 1.45): the normal it gives bends rays by
//   Snell's law at n 1.5, so the whole Dock reads as one curved lens; the slab also magnifies 12 % across;
// - a soft ~5 px Gaussian blur (24 golden-spiral taps on mip levels, rotated per pixel), crisper at the rim,
//   so the desktop stays recognisable through clear glass; red and blue split along the refraction;
// - vibrancy, an adaptive near-black tint (more over bright backdrops), a faint lift and top light;
// - All surfaces: MacShell's measured edge light (thin top and bottom line in the glass's own colour, a glow just
//   inside);
// - a white specular rim along the top and bottom edges (Apple), fine grain, and the drop shadows (dock contact + penumbra,
//   Control Center tiles from tokens);
// - under the cursor (hovered pill only): a droplet swelling the top rim (Gaussian ~8.5 px) with capillary
//   pinches either side, leaning with the motion; the bottom rim swells a little when the cursor rides
//   it; the ends stretch ~3 px; a liquid lens magnifies toward the cursor, the rim refracts a little
//   more there, and a glint glides along the warped rim.
const VS = `#version 300 es
in vec2 p; void main() { gl_Position = vec4(p, 0., 1.); }`;

type Surface = "dock" | "popup" | "widget";

// CSS superellipse(k) uses exponent 2^k. Bake these into each program. Popups and, since Dock step 1, the Dock
// (corner 40 % of its height, settings-bar.ts dockMetrics) use Tahoe's curve at the radius as given.
export const cornerProfile = (surface: Surface) => ({ surface, stretch: 1, power: 2 ** 1.55 });

/** Ends of long buttons: reach along the pill in radii, and the superellipse's exponent. */
const CAP = { reach: "1.2", power: "2.25" };

export const fragmentShader = ({ surface, stretch, power }: ReturnType<typeof cornerProfile>) => `#version 300 es
precision highp float;
uniform sampler2D bg;
uniform sampler2D discs;
uniform vec3 discSlots[${MAX}]; // mask index, horizontal center and square size relative to the glass
uniform vec2 res;
uniform float dpr;
uniform int hasBg;
uniform vec4 pills[${MAX}];
uniform float visibility[${MAX}];
uniform int capsules; // bit per pill: a tile in jelly motion, its ends stay round at any size
uniform vec4 hov;   // hovered pill index (-1 none), envelope 0..1, spring cursor x (canvas device px), y -1 bottom rim .. +1 top rim
uniform vec2 hov2;  // cursor velocity (CSS px/s), droplet sigma (device px)
out vec4 o;

// Look parameters from the settings (src/settings-bar.ts glassParams); defaults are the Calibrated preset.
uniform vec4 gp1;   // refract (inward rim displacement, CSS px), clarity (sharp share at the rim), rim light, vibrancy
uniform vec4 gp2;   // tint (veil opacity), frost scale (1 = ~2 px), corner radius (CSS px), outline 0/1
uniform vec3 tintRgb;
const bool popup = ${surface !== "dock"};
const bool widget = ${surface === "widget"};
uniform vec4 treatment; // adapted brightness, finish shade, Eco flag, Finish tint share
uniform int backdrop;
uniform int orient;  // dock edge: 0 bottom, 1 top, 2 left, 3 right
uniform float merge; // 0 floating pills .. 1 one connected bar
// A held slider or switch knob (src/ui/gel.ts), canvas px, y up. Its rail is drawn here too, so the glass can bend it.
${KNOB_GLSL}
uniform vec4 cover;   // what the page paints over the glass there
uniform vec4 marks[4]; // symbols the knob slides over: mask index (0: none), middle in canvas px y up, opacity
uniform float markSize;
uniform vec3 markInk;  // on the white knob
uniform vec3 markFg;   // on glass
#define REFRACT gp1.x
#define CLARITY gp1.y
#define RIM gp1.z
#define VIBRANCY gp1.w
#define TINT gp2.x
#define TINT_RGB tintRgb

// Screen (canvas, y up) to the pill frame and back. In the pill frame x runs along the dock and +y points
// away from the screen edge, so every orientation reuses the bottom dock's shaping and lighting.
vec2 toLocal(vec2 v) { return orient == 1 ? vec2(v.x, -v.y) : orient == 2 ? v.yx : orient == 3 ? vec2(v.y, -v.x) : v; }
vec2 toScreen(vec2 v) { return orient == 1 ? vec2(v.x, -v.y) : orient == 2 ? v.yx : orient == 3 ? vec2(-v.y, v.x) : v; }

float cornerOf(int i, vec2 b) {
  return (capsules >> i & 1) == 1 ? min(b.x, b.y) : min(gp2.z * dpr, b.y);
}

// Control Center's buttons and Spotlight's bar: ends as deep as the pill is high.
bool isCapsule(vec2 b, float r) { return popup && pills[1].z > 0. && (b.y <= 36. * dpr || r >= min(b.x, b.y)); }
// A long capsule's ends reach ${CAP.reach} radii along it on a superellipse, so the curve runs into the straight side with
// no jump in curvature. It turns into the plain circle as the pill gets round. CSS twin: --cap-shape in tokens.css.
vec2 capsuleEnds(vec2 b, float r, out float pw) {
  float longer = max(b.x, b.y) / max(min(b.x, b.y), 1.);
  pw = mix(2., ${CAP.power}, clamp((longer - 1.) / (${CAP.reach} - 1.), 0., 1.));
  return min(b, b.x >= b.y ? vec2(${CAP.reach} * r, r) : vec2(r, ${CAP.reach} * r));
}

// Match Solid's corner profile. Only evaluate the curved portion near
// a corner. The straight sections and square fullscreen edges stay exact.
float sdBox(vec2 p, vec2 b, float r) {
  vec2 edge = abs(p) - b;
  // Outside the furthest shadow, avoid evaluating other pills' corners.
  if (max(edge.x, edge.y) > 32. * dpr) return max(edge.x, edge.y);
  // Short, independent Control Center tiles have circular ends. The tall player
  // and single-sheet menus keep the shared continuous corners.
  float pw = ${power};
  vec2 radii = isCapsule(b, r) ? capsuleEnds(b, r, pw) : min(b, vec2(float(${stretch}) * r));
  vec2 q = edge + radii;
  if (min(radii.x, radii.y) < .001)
    return length(max(edge, 0.)) + min(max(edge.x, edge.y), 0.);
  if (min(q.x, q.y) < 0.) return max(edge.x, edge.y);
  vec2 u = q / radii;
  vec2 slope = pow(u, vec2(pw - 1.));
  float sum = dot(slope, u);
  float norm = pow(sum, 1. / pw);
  // Inside, the first-order estimate below folds into a starburst toward the corner's centre (thin lines in
  // the glass corners). The scaled norm is smooth there and meets max(edge) at the corner square's sides.
  if (norm < 1.) return (norm - 1.) * min(radii.x, radii.y);
  // Convert the normalized field to pixels for the rim and shadow.
  return (norm - 1.) * sum / max(norm * length(slope / radii), 1e-12);
}

float sig() { return max(hov2.y, 1.); }

// Outward swell of the rim at x (device px, pill-centred): a droplet minus a wider Gaussian, so pinches
// flank it; the trailing side stretches with the motion, the leading side steepens.
float droplet(float x, float act, float cx) {
  float dx = x - cx;
  float lean = clamp(hov2.x / 1400., -1., 1.);
  float R = sig() * (1. - .3 * lean * tanh(1.5 * dx / sig()));
  float u2 = dx * dx / (R * R);
  return act * dpr * (13.71 * exp(-.5 * u2) - 5.21 * exp(-.125 * u2));
}

// The capsule deformed by the droplet (act 0: the resting capsule). cx: cursor x relative to the pill centre.
float sdPill(vec2 q, vec2 hp, float r, float act, float cx) {
  if (act <= 0.) return sdBox(q, hp, r);
  float b = droplet(q.x, act, cx);
  float riding = smoothstep(.1, .9, -hov.w);
  float bTop = b * (1. - .25 * riding);
  float bBot = b * .32 * riding;
  float reach = 2.5 * sig();
  float sR = act * 3. * dpr * smoothstep(hp.x - reach, hp.x, cx);
  float sL = act * 3. * dpr * smoothstep(hp.x - reach, hp.x, -cx);
  vec2 hb = vec2(hp.x + .5 * (sL + sR), hp.y + .5 * (bTop + bBot));
  vec2 cc = vec2(.5 * (sR - sL), .5 * (bTop - bBot));
  return sdBox(q - cc, hb, clamp(r + .5 * (bTop + bBot), 0., hb.y));
}

// Canvas px (y up) to the capture texture (rows top first).
vec2 tuv(vec2 px) { return clamp(vec2(px.x, res.y - px.y) / res, vec2(0.), vec2(1.)); }
float rimAt(float s) { return 1. - sqrt(max(0., 1. - (1. - s) * (1. - s))); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(.06711056, .00583715)))); }
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * .1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// MacShell's natural blur (liquidglass.frag blurredDisp): 24 Gaussian-weighted taps on a golden spiral, each
// reading the mip level sized to the gap between taps, the spiral turned per pixel so leftover gaps become
// fine grain instead of ghost copies of the desktop. Red and blue shift along the refraction (dispersion)
// only where the rim bends the backdrop. Eco reads one prefiltered texel.
vec3 glassBlur(vec2 px, vec2 disp, float rad) {
  float R = max(rad, .5) * 1.5;
  // Widget backdrops arrive prefiltered. Keep refraction and tap positions
  // in screen pixels and compensate only for mip levels already applied.
  float density = min(1., float(textureSize(bg, 0).x) / res.x);
  float level = clamp(log2(max(R * .3618, 1.) * density) + .35, 0., 6.);
  if (treatment.z > .5) return textureLod(bg, tuv(px), log2(max(R * density, 1.))).bgr;
  float rot = ign(gl_FragCoord.xy) * 6.2831853;
  vec2 split = disp * .036;
  bool prism = dot(split, split) > .09;
  vec3 acc = vec3(0.);
  float wsum = 0.;
  for (int i = 0; i < 24; i++) {
    float fi = float(i) + .5, r = sqrt(fi / 24.), a = fi * 2.39996323 + rot, w = exp(-2.2 * r * r);
    vec2 at = px + vec2(cos(a), sin(a)) * r * R;
    vec3 c = textureLod(bg, tuv(at), level).bgr;
    // The capture is BGRA: .b holds red, .r blue.
    if (prism) c.rb = vec2(textureLod(bg, tuv(at + split), level).b, textureLod(bg, tuv(at - split), level).r);
    acc += c * w;
    wsum += w;
  }
  return acc / wsum;
}

// A colour that reads as c once the page's cover is over it.
vec3 under(vec3 c) { return (c - cover.rgb * cover.a) / max(1. - cover.a, .01); }

// Polynomial smooth minimum: k is the blend width; 0 is a plain union.
float smin(float a, float b, float k) {
  if (k <= 0.) return min(a, b);
  float h = max(k - abs(a - b), 0.) / k;
  return min(a, b) - h * h * k * .25;
}

// One pill's frame: centre (canvas px, y up) and half size along/across the dock.
void frame(vec4 r, out vec2 c, out vec2 hp) {
  vec2 hs = r.zw * .5;
  c = vec2(r.x + hs.x, res.y - r.y - hs.y);
  hp = orient >= 2 ? hs.yx : hs;
}

// The whole bar's frame (centre, half size), set in main before field() runs.
vec2 gBoxC, gBoxH;

// Every pill as one liquid surface: they melt together while the dock merges. The blend is zero at rest
// (no fillet bumps on a resting bar), and mid-merge the surface is clipped to the bar's thickness so the
// fillets between pills never rise above its top line.
// Control Center tiles: one soft shadow per tile (src/ui/tokens.css --s-tile-*), merged over every
// tile. Taking it from the nearest tile alone cut each shadow off at the middle of the gap.
float tileShadow(vec2 p) {
  float s = 0.;
  for (int i = 0; i < ${MAX}; i++) {
    vec4 r = pills[i];
    if (r.z <= 0.) break;
    vec2 c, hp;
    frame(r, c, hp);
    float d = sdBox(toLocal(p + vec2(0., ${f(SHADOW.offset)} * dpr) - c), hp, cornerOf(i, hp));
    s = max(s, visibility[i] * (1. - smoothstep(-${f(SHADOW.inset)} * dpr, ${f(SHADOW.reach)} * dpr, d)));
  }
  return ${f(SHADOW.alpha)} * s;
}

int popupOwner;
// MacShell draws no drop shadow under its Dock (MacDock.qml shadowAmt 0), app and tray menus or Control Center
// tiles (MacBar.qml shadowAmt 0); ours matches it. true brings ours back.
const bool SHADOWS = false;
float field(vec2 p) {
  // Popup controls do not merge. Reuse the nearest tile for the shadow and rim samples.
  if (popup) {
    vec2 c, hp;
    frame(pills[popupOwner], c, hp);
    return sdBox(toLocal(p - c), hp, cornerOf(popupOwner, hp));
  }
  float d = 1e5;
  for (int i = 0; i < ${MAX}; i++) {
    vec4 r = pills[i];
    if (r.z <= 0.) break; // setPills packs all active rectangles first.
    vec2 c, hp;
    frame(r, c, hp);
    float act = float(i) == hov.x ? hov.y : 0.;
    float cx = hov.z - (orient >= 2 ? c.y : c.x);
    d = smin(d, sdPill(toLocal(p - c), hp, min(gp2.z * dpr, hp.y), act, cx), sin(3.14159265 * merge) * 24. * dpr);
  }
  if (merge > 0. && merge < 1.) d = max(d, abs(toLocal(p - gBoxC).y) - gBoxH.y);
  return d;
}

void main() {
  vec2 p = gl_FragCoord.xy;
  o = vec4(0.);
  // The nearest pill owns the hover; the shading frame moves from it to the whole bar as the dock merges.
  int own = -1;
  float best = 1e5;
  vec4 box = vec4(1e5, 1e5, -1e5, -1e5);
  for (int i = 0; i < ${MAX}; i++) {
    vec4 r = pills[i];
    if (r.z <= 0.) break; // setPills packs all active rectangles first.
    vec2 ci, hpi;
    frame(r, ci, hpi);
    float di = sdBox(toLocal(p - ci), hpi, cornerOf(i, hpi));
    if (di < best) { best = di; own = i; }
    box = vec4(min(box.xy, r.xy), max(box.zw, r.xy + r.zw));
  }
  if (own < 0) return;
  popupOwner = own;
  float fade = popup ? visibility[own] : 1.;
  if (fade <= 0.) {
    // A hidden tile still lets its neighbours' shadows through.
    if (popup && SHADOWS) o = vec4(0., 0., 0., tileShadow(p));
    return;
  }
  vec2 c, hp, cU, hpU;
  frame(pills[own], c, hp);
  frame(vec4(box.xy, box.zw - box.xy), cU, hpU);
  gBoxC = cU;
  gBoxH = hpU;
  c = mix(c, cU, merge);
  hp = mix(hp, hpU, merge);
  bool vert = orient >= 2;
  vec2 q = toLocal(p - c);
  float act = float(own) == hov.x ? hov.y : 0.;
  // hov.z runs along the dock: canvas x, or canvas y (up) on a vertical dock.
  float cx = hov.z - (vert ? c.y : c.x);
  // The ownership pass already measured the unwarped surface.
  bool plain = popup || (merge == 0. && hov.y <= 0.);
  float d = plain ? best : field(p);
  if (!SHADOWS && plain && d >= 3. * dpr) return;

    // Drop shadow, light from above (screen): tight contact shadow and a wide faint penumbra.
    // Popup tile shadows already carry each tile's visibility.
    float shadow = popup && SHADOWS ? tileShadow(p) : 0.;
    if (!popup && SHADOWS) {
      float ds = field(p + vec2(0., 2. * dpr));
      float dsw = field(p + vec2(0., 5. * dpr));
      float contact = .13 * (1. - smoothstep(-1. * dpr, 5. * dpr, ds));
      float pen = 1. - smoothstep(-4. * dpr, 16. * dpr, dsw);
      shadow = contact + .1 * pen * pen - contact * .1 * pen * pen;
    }
    // Apple's Liquid Glass lift (WWDC25 "Meet Liquid Glass": shadows grow more prominent as text scrolls underneath
    // and nearly vanish over plain light backgrounds). Apple publishes no values: soft, wide and low, a little
    // below the glass; strength follows the backdrop's local detail (fine mip minus coarse mip) under each pixel.
    // Menus float highest, the Dock less, Control Center tiles barely.
    if (!SHADOWS && !widget) {
      float ds = field(p + vec2(0., 3. * dpr));
      float lift = 1. - smoothstep(-6. * dpr, 20. * dpr, ds);
      vec3 fine = textureLod(bg, tuv(p), 1.).bgr, coarse = textureLod(bg, tuv(p), 5.).bgr;
      float detail = smoothstep(.02, .18, length(fine - coarse));
      float amt = popup ? (pills[1].z > 0. ? .06 : .16) : .12;
      shadow = amt * lift * lift * mix(.25, 1., detail);
      if (popup) shadow *= visibility[own];
    }
    // MacShell's slab (0-ss/MacShell dockglass.frag, liquidglass.frag): a convex squircle bezel 36 % of the
    // glass's height deep (at most 26 px, widened 1.45x), so the whole Dock is one curved lens.
    float bz = min(.72 * hp.y, 26. * dpr) * 1.45;
    // The droplet bends the field: it is no longer a true distance, and on the bulge's flanks its slope is well
    // above 1, so edges drawn from d would shrink below a pixel and step. dn divides by the measured slope.
    // The bezel needs the edge direction across its whole depth, not only at the rim.
    vec2 e = vec2(1., 0.);
    vec2 gr = vec2(0., 1.);
    float dn = d;
    // Keep a margin around the bezel for antialiasing and the smoothed depth.
    // A swollen dock can have steep outer slopes even several pixels out.
    if (!plain || (d >= -bz - 3. * dpr && d < 3. * dpr)) {
      gr = .5 * vec2(field(p + toScreen(e.xy)) - field(p - toScreen(e.xy)),
                     field(p + toScreen(e.yx)) - field(p - toScreen(e.yx)));
      dn = d / max(length(gr), .25);
    }
    // Integrate the rim over the pixel, not just its center. The local
    // distance gradient supplies four samples without four backdrop reads.
    vec2 n = normalize(gr + 1e-6);
    // Apple's floating edge (an iPhone's Control Center): a very thin dark line right outside the
    // left and right edges only, fading out over ~2 px and round the corners (n.x cubed), never a hard outline.
    // Fade back to zero inside too, before the nearest side changes at a diagonal.
    float edgeLift = .14 * smoothstep(-2. * dpr, 0., dn)
                   * (1. - smoothstep(-.5 * dpr, 2. * dpr, dn)) * pow(abs(n.x), 3.);
    shadow = 1. - (1. - shadow) * (1. - edgeLift * (popup ? visibility[own] : 1.));
    vec2 offsets = .25 * vec2(n.x + n.y, n.x - n.y);
    vec4 depths = vec4(dn) + vec4(offsets, -offsets);
    float aa = max(.62, .55 * dpr);
    vec4 coverage = 1. - smoothstep(vec4(-aa), vec4(aa), depths);
    float alpha = dot(coverage, vec4(.25));
    if (alpha <= 0.) {
      o = vec4(0., 0., 0., popup ? shadow : shadow * fade);
      return;
    }

    float dxc = q.x - cx;
    float prox = act * exp(-.5 * dxc * dxc / (sig() * sig()));
    float t = max(-dn, 0.);
    float rimF = rimAt(clamp(t / (26. * dpr), 0., 1.));
    // Deeper than the corner radius the field is max(edge x, edge y): its depth creases along each corner's
    // diagonal and its normal flips there, which drew dark wedges in the corners. Round the depth with a smooth
    // max whose width grows from 0 at the corner radius (so it stays continuous), and hand the normal over to a
    // box rounded as deep as the bezel, whose contours never crease where the bezel bends light.
    float rc = max(cornerOf(own, hp), 2. * dpr);
    float rn = min(max(gp2.z * dpr, bz), min(hp.x, hp.y));
    vec2 qn = max(abs(q) - (hp - rn), 0.);
    if (isCapsule(hp, cornerOf(own, hp))) {
      // Its own curve all the way in, or a circle's normals would show where the end meets the side.
      float pw;
      vec2 ends = capsuleEnds(hp, cornerOf(own, hp), pw);
      qn = pow(max(abs(q) - (hp - ends), 0.) / ends, vec2(pw - 1.)) / ends * rc;
    }
    if (dot(qn, qn) > 1e-8) n = normalize(mix(n, normalize(qn) * sign(q), smoothstep(0., rc, t)));
    if (t > rc) {
      vec2 eb = abs(q) - hp;
      float hk = min(2. * (t - rc), 8. * dpr), hh = max(hk - abs(eb.x - eb.y), 0.) / hk;
      t = max(-(max(eb.x, eb.y) + hh * hh * hk * .25), 0.);
    }
    float u = clamp(t / bz, 0., 1.), om = 1. - u, om4 = om * om * om * om;
    float slope = min(om * om * om / pow(max(1. - om4, 1e-3), .75), 7.);
    vec2 ns = toScreen(n);
    // Snell at n 1.5, the ray entering straight down; the hover swell refracts a little more.
    vec3 rd = refract(vec3(0., 0., -1.), normalize(vec3(ns * slope, 1.)), 1. / 1.5);
    vec2 disp = rd.xy / max(-rd.z, .2) * REFRACT * (30. / 36.4) * 1.35 * dpr * (1. + .35 * prox);
    // The whole slab is a gentle lens across its height (12 %), then the rim's refraction.
    vec2 at = c + toScreen(vec2(q.x, q.y * .88)) + disp;
    // Liquid lens: magnify toward the cursor.
    vec2 lc = vert ? vec2(c.x, hov.z) : vec2(hov.z, c.y);
    vec2 toC = at - lc;
    at = lc + toC * (1. - .12 * prox * (1. - .5 * clamp(length(toC) / hp.y * .25, 0., 1.)));

    // The held knob is a small lens of the same glass: the slab's bezel, but clearer.
    bool held = popup && knob.z > 0.;
    vec2 kn = vec2(0.), bent = vec2(0.);
    float kd = 1e5, kIn = 0.;
    if (held) {
      kd = capsule(p - knob.xy, knob.zw, kn);
      kIn = 1. - smoothstep(-aa, aa, kd);
      bent = knobBend(kd, kn);
      at += bent * 2.;
    }
    float clear = kIn * press;

    vec3 col;
    float lum = .5;
    // Unvisited desktop regions have no approved wallpaper pixels yet.
    // Use the translucent rim while moving or opening a new widget menu (desk.rs captures well around the glass,
    // so this is rare and brief).
    bool clearOnly = backdrop == 0;
    if (widget && !clearOnly && hasBg == 1)
      clearOnly = textureLod(bg, tuv(at), 0.).a < .99;
    if (hasBg == 1 && !clearOnly) {
      lum = treatment.x;
      // A soft ~5 px Gaussian, a little crisper right at the curved rim: the desktop stays recognisable.
      col = glassBlur(at, disp, 7. * dpr * gp2.y * mix(.45, 1., smoothstep(0., bz, t)) * (1. - .75 * clear));
    } else if (clearOnly && widget) {
      // Clear glass until the desktop under it is captured: a light, thin veil over the real desktop (seen through
      // the canvas), never the dark slab that read as a black box behind a dragged widget or a new menu.
      col = vec3(.40, .41, .44);
    } else if (clearOnly) {
      // Capture-visible glass keeps the rim and transmits the desktop through alpha.
      col = max(TINT_RGB, vec3(.085, .10, .145));
    } else {
      col = vec3(.30, .30, .36);
    }

    float luma = dot(col, vec3(.2126, .7152, .0722));
    col = max(mix(vec3(luma), col, VIBRANCY), 0.);
    // Adaptive tint (dockglass.frag): more over bright backdrops, less over dark ones, plus the Finish setting.
    float veil = clamp(.231 * mix(.78, 1.28, smoothstep(.3, .8, luma)) + .26 * TINT + treatment.w, 0., .9) * (1. - .6 * clear);
    col = mix(col, TINT_RGB, veil);
    col = mix(col, vec3(1.), ${GLASS_LIFT} + .2 * TINT);
    // Soft light from above.
    col += .034 * (.5 + .5 * clamp(q.y / hp.y, -1., 1.));
    float tc = t / dpr;
    float top = smoothstep(0., .95, n.y);
    // Dock edge light, measured by MacShell from the real macOS Dock: a thin line along the top (+16 %) and
    // bottom (+28 %) fading round the corners, a whisper on the sides, a short glow just inside, all
    // scaled from the glass's own colour so the border takes the colour of what is behind it.
    float aY = pow(abs(n.y), 1.5);
    float wT = smoothstep(-.3, .3, n.y);
    // MacShell's line is .55 px wide; .8 keeps it smooth on curves at 100 % scaling.
    float kk = (tc - .7) / .8;
    float fE = ((.025 + aY * mix(.275, .155, wT)) * exp(-kk * kk) + aY * mix(.10, .055, wT) * exp(-tc / mix(3., 4.5, wT))) * RIM / 1.05;
    col = col * (1. + fE) + fE * .1;
    // Apple's rim (iPhone): a crisp white band along the top and bottom edges, top a little
    // brighter, fading round the corners to nothing on the sides; ~1.3 px deep and smooth inward, so it stays
    // antialiased on the curve. Local n, so a vertical dock lights its long edges too.
    col = mix(col, vec3(1.), exp(-tc / 1.3) * pow(abs(n.y), 3.) * (n.y > 0. ? 1. : .8) * .4 * RIM / 1.05);
    if (held) {
      vec4 ink = knobLayer(p);
      if (ink.a > 0.) col = mix(col, under(ink.rgb / ink.a), ink.a);
      alpha = max(alpha, ink.a);
      if (marks[0].x > 0.) {
        // Seen through the lens the symbols are larger, and they bend at its rim.
        vec2 r = knob.xy + (p + bent - knob.xy) / (1. + .22 * clear);
        float lod = max(0., log2(float(${discPx}) / markSize) - 2.), sum = 0.;
        for (int m = 0; m < 4; m++) {
          if (marks[m].x <= 0.) continue;
          vec2 uv = (r - marks[m].yz) * vec2(1., -1.) / markSize + .5;
          if (any(lessThan(uv, vec2(0.))) || any(greaterThan(uv, vec2(1.)))) continue;
          const vec2 by[4] = vec2[4](vec2(.125, -.375), vec2(-.375, -.125), vec2(.375, .125), vec2(-.125, .375));
          for (int i = 0; i < 4; i++)
            sum += .25 * marks[m].w * textureLod(discs, vec2((marks[m].x - 1. + clamp(uv.x + by[i].x / markSize, 0., 1.)) / float(${discCount}), clamp(uv.y + by[i].y / markSize, 0., 1.)), lod).a;
        }
        col = mix(col, under(mix(markFg, markInk, kIn * (1. - press))), min(sum, 1.));
        alpha = max(alpha, min(sum, 1.));
      }
    }
    // Fine triangular grain, the same on every channel: texture, not colour noise.
    col += (hash12(gl_FragCoord.xy) + hash12(gl_FragCoord.xy * 1.7 + 17.) - 1.) * .009;
    // Glint gliding along the warped rim with the cursor, strongest on the top side.
    float band = smoothstep(-5. * dpr, -.5 * dpr, dn) * (1. - smoothstep(-.5 * dpr, .6 * dpr, dn));
    float glint = act * exp(-dxc * dxc / (1.44 * sig() * sig())) * band;
    col = mix(col, vec3(1.), glint * RIM * (.38 * top + .10));

    if (clearOnly && widget) {
      alpha *= mix(.26, .9, clamp(rimF, 0., 1.));
    } else if (clearOnly) {
      alpha *= mix(.64, .94, clamp(rimF, 0., 1.));
      alpha += (1. - alpha) * treatment.y;
    }
    o = vec4(clamp(col, 0., 1.) * alpha, alpha + (1. - alpha) * shadow);
    // Use this fragment's actual glass center and diameter. No second transform,
    // pixel snapping or compositor layer between the glass rim and the symbol.
    vec3 glyph = discSlots[own];
    if (popup && glyph.x > 0.) {
      float size = glyph.z * hp.y;
      vec2 center = c + vec2(glyph.y * hp.x, 0.);
      vec2 uv = (p - center) * vec2(1., -1.) / size + .5;
      if (all(greaterThanEqual(uv, vec2(0.))) && all(lessThanEqual(uv, vec2(1.)))) {
        // Eight samples from a finer level: one blended sample was soft, most of all while the icon grows.
        const vec2 at[8] = vec2[8](vec2(.0625, -.1875), vec2(-.0625, .1875), vec2(.3125, .0625), vec2(-.1875, -.3125),
          vec2(-.3125, .3125), vec2(-.4375, -.0625), vec2(.1875, .4375), vec2(.4375, -.4375));
        float lod = max(0., log2(float(${discPx}) / size) - 2.), ink = 0.;
        for (int i = 0; i < 8; i++) {
          vec2 s = clamp(uv + at[i] / size, 0., 1.);
          ink += textureLod(discs, vec2((glyph.x - 1. + s.x) / float(${discCount}), s.y), lod).a;
        }
        o = mix(o, vec4(1.), ink * .125);
      }
    }
    o *= fade;
}`;

export class Glass {
  private gl: WebGL2RenderingContext;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private tex: WebGLTexture;
  private discSlots = new Float32Array(MAX * 3);
  private sheetState: "idle" | "loading" | "ready" = "idle";
  private capsules = 0;
  private visibility = new Float32Array(MAX).fill(1);
  private pills = new Float32Array(MAX * 4);
  private hasBg = 0;
  private adaptive = new Adaptation();
  private finish = optics({});
  private eco = false;
  private reduced = matchMedia("(prefers-reduced-motion: reduce)");
  private unwatch: () => void;
  private hov = [-1, 0, 0, 1, 0, 1];
  private orient = 0;
  private params: GlassParams = DEFAULTS;
  private raf = 0;
  private loading = false;
  private again = false;
  private disposed = false;
  private detach?: () => void;

  dispose() {
    this.disposed = true;
    this.canvas.removeAttribute("data-discs");
    this.unwatch();
    cancelAnimationFrame(this.raf);
    this.detach?.();
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  /** Set by the look-tuning harness: ignore live frames. */
  frozen = false;

  /** `label`: this bar window's label; its strip is served at glass://<label>. */
  constructor(private canvas: HTMLCanvasElement, private label: string, live = true, private surface: Surface = "dock") {
    const gl = canvas.getContext("webgl2", { premultipliedAlpha: true, alpha: true, antialias: false,
      // Popups repaint only the part that moved (damage).
      preserveDrawingBuffer: surface !== "dock" })!;
    this.gl = gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fragmentShader(cornerProfile(surface))));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    for (const k of ["bg", "discs", "discSlots", "res", "dpr", "hasBg", "pills", "visibility", "capsules", "hov", "hov2", "gp1", "gp2", "tintRgb", "treatment", "backdrop", "orient", "merge", "knob", "rail", "railInk", "fillInk", "cover", "press", "marks", "markSize", "markInk", "markFg"]) this.u[k] = gl.getUniformLocation(prog, k);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    this.tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.unwatch = watchOptics((finish, eco) => {
      this.finish = finish;
      this.eco = eco;
      this.invalidate();
    });
    this.resize();
    // Frames arrive in a WebView2 shared buffer (no copy per frame); glass:// stays the fallback.
    const wv = (window as any).chrome?.webview;
    if (wv && live) {
      const receive = (e: any) => {
        if (e.additionalData?.label !== this.label) return;
        if (this.shared) wv.releaseBuffer(this.shared);
        this.shared = e.getBuffer();
        this.sharedSeq = -1;
        this.load();
      };
      wv.addEventListener("sharedbufferreceived", receive);
      this.detach = () => {
        wv.removeEventListener("sharedbufferreceived", receive);
        if (this.shared) wv.releaseBuffer(this.shared);
        this.shared = undefined;
      };
      invoke("glass_shared").catch(() => {});
    }
  }
  private shared?: ArrayBuffer;
  private sharedSeq = -1;

  resize() {
    const dpr = devicePixelRatio;
    // Assigning even the same dimensions clears the WebGL drawing buffer.
    const width = Math.round(innerWidth * dpr), height = Math.round(innerHeight * dpr);
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    this.invalidate();
  }

  private prepareDiscs() {
    this.sheetState = "loading";
    const image = new Image();
    image.onload = () => {
      if (this.disposed) return;
      const gl = this.gl;
      const texture = gl.createTexture();
      if (!texture) return;
      gl.activeTexture(gl.TEXTURE1);
      try {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.generateMipmap(gl.TEXTURE_2D);
        this.sheetState = "ready";
        this.invalidate();
      } finally {
        gl.activeTexture(gl.TEXTURE0);
      }
    };
    image.src = discSheet();
  }

  /** Pill rectangles in CSS px. */
  private merge = 0;
  setPills(rects: DOMRect[], merge = 0, opacity?: number[], parts?: NodeListOf<HTMLElement>) {
    this.discSlots.fill(0);
    this.capsules = 0;
    parts?.forEach((part, i) => {
      if (part.style.getPropertyValue("--gel-radius") && part.getBoundingClientRect().height <= 72) this.capsules |= 1 << i;
      const slot = discSlot(part.dataset.disc);
      if (!slot || i >= MAX) return;
      const face = rects[i];
      if (!face?.width || !face.height) return;
      // Footer buttons place their icon beside a variable-width label. Keep
      // that anchor in the face's coordinates throughout hover and press.
      const badge = part.classList.contains("inline") ? part.querySelector(".round")?.getBoundingClientRect() : null;
      this.discSlots[3 * i] = slot;
      this.discSlots[3 * i + 1] = badge ? (2 * (badge.x - face.x) + badge.width) / face.width - 1 : 0;
      this.discSlots[3 * i + 2] = badge ? 2 * badge.height / face.height : 2 / 3;
    });
    if (this.sheetState === "idle" && this.discSlots.some(Boolean)) this.prepareDiscs();
    this.visibility.fill(1);
    if (opacity) this.visibility.set(opacity.slice(0, MAX));
    this.merge = merge;
    const dpr = devicePixelRatio;
    const was = this.pills.slice(), look = [...this.visibility, ...this.discSlots, this.capsules, merge].join();
    this.pills.fill(0);
    rects.slice(0, MAX).forEach((r, i) => this.pills.set([r.x * dpr, r.y * dpr, r.width * dpr, r.height * dpr], i * 4));
    if (look !== this.lookKey) { this.lookKey = look; this.invalidate(); return; }
    for (let i = 0; i < was.length; i += 4) {
      const now = this.pills.subarray(i, i + 4), old = was.subarray(i, i + 4);
      if (now.every((v, n) => v === old[n])) continue;
      // A tile that comes or goes changes more than its own place.
      if (!now[2] || !old[2]) { this.invalidate(); return; }
      this.touch(old[0], old[1], old[2], old[3]);
      this.touch(now[0], now[1], now[2], now[3]);
    }
  }
  private lookKey = "";

  /** Canvas px to repaint, x, y, right, bottom from the top left; null: everything. */
  private damage: [number, number, number, number] | null = null;
  private touch(x: number, y: number, w: number, h: number) {
    if (this.surface === "dock") { this.invalidate(); return; }
    // Nothing is queued: start a new area. Otherwise widen it, unless everything repaints anyway.
    if (!this.raf) { this.damage = [x, y, x + w, y + h]; this.schedule(); return; }
    const d = this.damage;
    if (d) this.damage = [Math.min(d[0], x), Math.min(d[1], y), Math.max(d[2], x + w), Math.max(d[3], y + h)];
  }

  private marks = new Float32Array(16);
  private knob: Knob | null = null;
  /** The slider or switch knob drawn as glass while it is held (null: the page draws it). */
  setKnob(knob: Knob | null) {
    if (knob === this.knob) return;
    const px = devicePixelRatio;
    for (const k of [this.knob, knob]) {
      if (!k) continue;
      const left = Math.min(k.rail[0], k.x - k.hx), right = Math.max(k.rail[0] + k.rail[1], k.x + k.hx);
      const half = Math.max(k.hy, k.rail[2] / 2);
      this.touch(left * px, (k.y - half) * px, (right - left) * px, 2 * half * px);
    }
    this.knob = knob;
  }

  /** Hover state for the droplet: pill index (-1 none), envelope 0..1, cursor x (CSS px), y -1..1, velocity (CSS px/s), sigma (CSS px). */
  setHover(index: number, active: number, x: number, y: number, vel: number, sigma: number) {
    const dpr = devicePixelRatio;
    this.hov = [index, active, x * dpr, y, vel, sigma * dpr];
    this.invalidate();
  }

  /** The dock's screen edge. */
  setOrient(pos: "Bottom" | "Top" | "Left" | "Right") {
    this.orient = ["Bottom", "Top", "Left", "Right"].indexOf(pos);
    this.invalidate();
  }

  /** Look parameters from the settings. */
  setParams(p: GlassParams) {
    this.params = p;
    this.invalidate();
  }

  /** BGRA rows covering the whole window. */
  upload(w: number, h: number, bgra: Uint8Array) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, bgra);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.hasBg = 1;
    this.invalidate();
    // Sample a staggered grid, independent of the full-resolution texture upload.
    let sum = 0, count = 0;
    for (let y = 0; y < h; y += 4) {
      for (let x = (y >> 2) % Math.min(w, 4); x < w; x += 4) {
        const i = (y * w + x) * 4;
        sum += .0722 * bgra[i] + .7152 * bgra[i + 1] + .2126 * bgra[i + 2];
        count++;
      }
    }
    if (count) this.adaptive.target(sum / count / 255, performance.now(), this.reduced.matches);
  }

  /** Adapted brightness and the finish veil, once a backdrop is available. */
  onBackdrop?: (luma: number, shade: number) => void;

  /** Pulls the latest captured strip. Coalesces while a fetch is in flight. */
  async load() {
    if (this.disposed || this.frozen) return;
    if (this.shared && this.shared.byteLength >= 16) {
      const v = new DataView(this.shared);
      const [seq, w, h] = [v.getUint32(0, true), v.getUint32(4, true), v.getUint32(8, true)];
      if (seq === this.sharedSeq) return;
      if (seq !== 0 && 16 + w * h * 4 <= this.shared.byteLength) {
        this.sharedSeq = seq;
        this.upload(w, h, new Uint8Array(this.shared, 16, w * h * 4));
        return;
      }
    }
    if (this.loading) { this.again = true; return; }
    this.loading = true;
    try {
      const buf = await (await fetch(convertFileSrc(this.label, "glass"))).arrayBuffer();
      if (!this.disposed && buf.byteLength > 8 && !this.frozen) {
        const v = new DataView(buf);
        this.upload(v.getUint32(0, true), v.getUint32(4, true), new Uint8Array(buf, 8));
      }
    } finally {
      this.loading = false;
      if (this.again) { this.again = false; this.load(); }
    }
  }

  invalidate() {
    this.damage = null;
    this.schedule();
  }
  private schedule() {
    if (!this.disposed && !this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); });
  }

  private fading?: ReturnType<typeof setTimeout>;
  /** Follows the brightness while it changes. Drawing every screen frame of it doubled the load over a video, and
   *  waiting with requestAnimationFrame makes the browser prepare frames nobody needs. */
  private fade(drawn: number) {
    clearTimeout(this.fading);
    if (this.disposed || !this.adaptive.active) return;
    this.fading = setTimeout(() => this.adaptive.due(performance.now(), drawn) ? this.invalidate() : this.fade(drawn), 5);
  }

  // Already inside the layout animation frame. Paint alongside the icons.
  flushFrame() {
    if (!this.raf) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.draw();
  }

  private draw() {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.uniform1i(this.u.bg, 0);
    if (this.sheetState === "ready") {
      gl.uniform1i(this.u.discs, 1);
      gl.uniform3fv(this.u.discSlots, this.discSlots);
      this.canvas.toggleAttribute("data-discs", this.discSlots.some(Boolean));
    }
    gl.uniform2f(this.u.res, this.canvas.width, this.canvas.height);
    gl.uniform1f(this.u.dpr, devicePixelRatio);
    gl.uniform1i(this.u.hasBg, this.hasBg);
    gl.uniform4fv(this.u.pills, this.pills);
    gl.uniform1i(this.u.capsules, this.capsules);
    if (this.u.visibility) gl.uniform1fv(this.u.visibility, this.visibility);
    gl.uniform4f(this.u.hov, this.hov[0], this.hov[1], this.hov[2], this.hov[3]);
    gl.uniform2f(this.u.hov2, this.hov[4], this.hov[5]);
    const g = this.params;
    const lum = this.adaptive.at(performance.now());
    const shade = shadeFor(this.surface, lum, this.finish.tint);
    if (this.hasBg) this.onBackdrop?.(lum, shade);
    this.fade(lum);
    gl.uniform4f(this.u.treatment, lum, shade, this.eco ? 1 : 0, .36 * this.finish.tint);
    gl.uniform4f(this.u.gp1, g.refract * this.finish.refract, g.clarity, g.rim, g.vibrancy);
    gl.uniform4f(this.u.gp2, g.tint, g.frost / 0.2 * this.finish.blur, g.radius * (1 - this.merge), g.outline ? 1 : 0);
    gl.uniform1f(this.u.merge, this.merge);
    gl.uniform3f(this.u.tintRgb, g.tintRgb[0] / 255, g.tintRgb[1] / 255, g.tintRgb[2] / 255);
    gl.uniform1i(this.u.backdrop, g.backdrop ? 1 : 0);
    gl.uniform1i(this.u.orient, this.orient);
    const k = this.knob, px = devicePixelRatio;
    sendKnob(gl, this.u, k, px, 0, this.canvas.height);
    if (k) gl.uniform4fv(this.u.cover, k.cover);
    // Until the masks are loaded the page keeps drawing the symbols (data-discs).
    const marks = this.sheetState === "ready" ? k?.marks : undefined;
    this.marks.fill(0);
    marks?.at.slice(0, 4).forEach(([slot, x, y, alpha], i) => this.marks.set([slot, x * px, this.canvas.height - y * px, alpha], 4 * i));
    gl.uniform4fv(this.u.marks, this.marks);
    if (marks) {
      gl.uniform1f(this.u.markSize, marks.size * px);
      gl.uniform3fv(this.u.markInk, marks.ink.slice(0, 3));
      gl.uniform3fv(this.u.markFg, marks.fg.slice(0, 3));
    }
    gl.clearColor(0, 0, 0, 0);
    if (!this.damage) gl.clear(gl.COLOR_BUFFER_BIT);
    // The top-right host leaves travel room. Shade only the live glass and shadow.
    const crop = this.surface !== "dock" && this.pills[2] > 0;
    if (crop) {
      let [x, y, right, bottom] = this.damage ?? [Infinity, Infinity, 0, 0];
      const p = this.pills;
      for (let i = 0; !this.damage && i < p.length && p[i + 2] > 0; i += 4) {
        x = Math.min(x, p[i]); y = Math.min(y, p[i + 1]);
        right = Math.max(right, p[i] + p[i + 2]); bottom = Math.max(bottom, p[i + 1] + p[i + 3]);
      }
      const pad = Math.ceil(24 * devicePixelRatio);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(Math.floor(x) - pad, this.canvas.height - Math.ceil(bottom) - pad,
        Math.ceil(right) - Math.floor(x) + 2 * pad, Math.ceil(bottom) - Math.floor(y) + 2 * pad);
      if (this.damage) gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (crop) gl.disable(gl.SCISSOR_TEST);
    // Even a no-op remove notifies theme observers and repaints every glass control.
    const classes = document.documentElement.classList;
    if ((this.hasBg || !g.backdrop) && classes.contains("opaque")) classes.remove("opaque");
  }
}
