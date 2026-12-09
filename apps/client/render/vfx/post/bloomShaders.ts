/** Bloom shaders (renderer-native; inline strings so they load the same in Vite and in tests). */

export const POST_VERT = `#version 300 es
layout(location = 0) in vec2 a_pos;
out vec2 v_uv;
void main() {
    v_uv = a_pos * 0.5 + 0.5;
    gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const HEAD = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_texel; // 1 / size of u_src
in vec2 v_uv;
out vec4 fragColor;
`;

/** Bright pass: 4 taps over the frame, soft-knee threshold per tap (kneeCurve in bloomMath.ts). */
export const EXTRACT_FRAG = `${HEAD}
uniform vec3 u_params; // threshold, knee, tap offset in source texels
vec3 bright(vec2 uv) {
    vec3 c = texture(u_src, uv).rgb;
    float b = max(c.r, max(c.g, c.b));
    float soft = clamp(b - u_params.x + u_params.y, 0.0, 2.0 * u_params.y);
    soft = soft * soft / (4.0 * u_params.y + 1e-4);
    float k = max(soft, b - u_params.x) / max(b, 1e-4);
    return c * k;
}
void main() {
    vec2 o = u_texel * u_params.z;
    vec3 c = bright(v_uv + vec2(-o.x, -o.y)) + bright(v_uv + vec2(o.x, -o.y))
           + bright(v_uv + vec2(-o.x, o.y)) + bright(v_uv + vec2(o.x, o.y));
    fragColor = vec4(c * 0.25, 1.0);
}
`;

/** 13-tap downsample (the call-of-duty advanced-warfare filter): weights 0.5 centre box + four 0.125 corner boxes. */
export const DOWN_FRAG = `${HEAD}
void main() {
    vec2 t = u_texel;
    vec3 a = texture(u_src, v_uv + t * vec2(-2.0, -2.0)).rgb;
    vec3 b = texture(u_src, v_uv + t * vec2( 0.0, -2.0)).rgb;
    vec3 c = texture(u_src, v_uv + t * vec2( 2.0, -2.0)).rgb;
    vec3 d = texture(u_src, v_uv + t * vec2(-2.0,  0.0)).rgb;
    vec3 e = texture(u_src, v_uv).rgb;
    vec3 f = texture(u_src, v_uv + t * vec2( 2.0,  0.0)).rgb;
    vec3 g = texture(u_src, v_uv + t * vec2(-2.0,  2.0)).rgb;
    vec3 h = texture(u_src, v_uv + t * vec2( 0.0,  2.0)).rgb;
    vec3 i = texture(u_src, v_uv + t * vec2( 2.0,  2.0)).rgb;
    vec3 j = texture(u_src, v_uv + t * vec2(-1.0, -1.0)).rgb;
    vec3 k = texture(u_src, v_uv + t * vec2( 1.0, -1.0)).rgb;
    vec3 l = texture(u_src, v_uv + t * vec2(-1.0,  1.0)).rgb;
    vec3 m = texture(u_src, v_uv + t * vec2( 1.0,  1.0)).rgb;
    vec3 r = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
    fragColor = vec4(r, 1.0);
}
`;

/** 3x3 tent upsample; blended additively onto the larger mip with a constant weight. */
export const UP_FRAG = `${HEAD}
void main() {
    vec2 t = u_texel;
    vec3 r = texture(u_src, v_uv).rgb * 4.0;
    r += texture(u_src, v_uv + vec2(-t.x, 0.0)).rgb * 2.0;
    r += texture(u_src, v_uv + vec2( t.x, 0.0)).rgb * 2.0;
    r += texture(u_src, v_uv + vec2(0.0, -t.y)).rgb * 2.0;
    r += texture(u_src, v_uv + vec2(0.0,  t.y)).rgb * 2.0;
    r += texture(u_src, v_uv + vec2(-t.x, -t.y)).rgb;
    r += texture(u_src, v_uv + vec2( t.x, -t.y)).rgb;
    r += texture(u_src, v_uv + vec2(-t.x,  t.y)).rgb;
    r += texture(u_src, v_uv + vec2( t.x,  t.y)).rgb;
    fragColor = vec4(r * (1.0 / 16.0), 1.0);
}
`;

/**
 * Composite: adds mip 0 (scaled by intensity) onto the frame via ONE,ONE blending, in place. With PSX on, the bloom is
 * sampled once per low-resolution scene pixel (u_grid = origin x, origin y, pixel size) so the glow pixelates with the world.
 */
export const COMPOSITE_FRAG = `${HEAD}
uniform vec4 u_grid; // x0, y0 (GL window coords of the scene rect), pixel size (0 = off), intensity
uniform vec2 u_size; // frame size in px
void main() {
    vec2 uv = v_uv;
    if (u_grid.z > 0.0) {
        vec2 p = gl_FragCoord.xy;
        p = u_grid.xy + (floor((p - u_grid.xy) / u_grid.z) + 0.5) * u_grid.z;
        uv = p / u_size;
    }
    fragColor = vec4(texture(u_src, uv).rgb * u_grid.w, 0.0);
}
`;
