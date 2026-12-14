# @destack/shader

Draw fragment shader effects in views, colored by the theme.

## Overview

`@destack/shader` is shader effects for Solid, like Paper Shaders in the colors of the person's theme.
You draw ready-made effects, or fragment shaders of your own.

1. **Effects**: draw a ready-made effect, such as `MeshGradient`, `Metaballs` or `Waves`, one per entry.
2. **Shaders**: draw a custom GLSL ES 3.0 fragment shader with its uniforms in a `Shader`.

For example, this is how you draw an effect in the theme's colors.

```tsx
import { Metaballs } from "@destack/shader/metaballs";
import { color, swatch } from "@destack/theme/tokens.stylex";

// draw metaballs in the accent's colors
export const Background = () => (
    <Metaballs
        colors={[swatch.accentSolid, swatch.accentTint]}
        colorBack={color.background}
        speed={0.5}
    />
);
```

## Reference

### Effects

Each effect is a component at `@destack/shader/<effect>`, such as `waves` or `god-rays`, with its colors, `speed`, `frame`, `fit` and `scale`.
Some take `colors`, and others `colorFront` and `colorBack`.

```tsx
import { Waves } from "@destack/shader/waves";
import { swatch } from "@destack/theme/tokens.stylex";

// draw still waves in the accent color
export const Still = () => <Waves colorFront={swatch.accentSolid} speed={0} />;
```

### Shaders

`Shader` draws a fragment shader in WebGL2, and pauses it where the person reduces motion; a theme token can color a uniform.
A shader reads its time as `u_time`, and its coordinates as `v_objectUV`, `v_responsiveUV`, `v_patternUV` and `v_imageUV`, with their box sizes.

```tsx
import { Shader } from "@destack/shader";
import { swatch } from "@destack/theme/tokens.stylex";

// glow from the center, pulsing over time
const glow = `#version 300 es
precision mediump float;
uniform float u_time;
uniform vec4 u_color;
in vec2 v_objectUV;
out vec4 fragColor;
void main() {
  float glow = clamp(1. - length(v_objectUV) * (1.6 + .2 * sin(u_time)), 0., 1.);
  fragColor = u_color * glow;
}`;

// draw it in the accent color
export const Halo = () => (
    <Shader fragmentShader={glow} uniforms={{ u_color: swatch.accentSolid }} />
);
```

`speed` and `frame` set the time, where a `speed` of 0 freezes a frame, and the other properties set the source, the uniforms and the resolution.

```tsx excerpt src/shader/shader.tsx
/** The properties of a shader besides its declared ones: its code, uniforms and element. */
export interface ShaderAttributes extends Omit<
    JSX.HTMLAttributes<HTMLDivElement>,
    "class" | "style"
> {
    /** The GLSL ES 3.0 fragment shader. */
    readonly fragmentShader: string;
    /** The uniforms by GLSL name: numbers, vectors, CSS colors and theme tokens, or images. */
    readonly uniforms: ShaderValues;
    /** The least pixel ratio to render at, 2 by default. */
    readonly minPixelRatio?: number;
    /** The most device pixels to render. */
    readonly maxPixelCount?: number;
    /** Whether slow frames lower the resolution, adaptive by default. */
    readonly resolution?: ShaderResolution;
    /** The image uniforms that get mipmaps. */
    readonly mipmaps?: readonly string[];
    /** The content drawn over the shader. */
    readonly children?: JSX.Element;
    /** What shows where the shader cannot draw, such as a still image. */
    readonly fallback?: JSX.Element;
    /** Handle the shader failing to draw. */
    readonly onFailure?: (failure: ShaderFailure) => void;
    /** Receive each mount the shader builds, to read its animation time. */
    readonly onMount?: (mount: ShaderMount) => void;
    /** The StyleX styles applied after the shader's styles. */
    readonly xstyle?: style.Styles;
    /** The inline style applied last. */
    readonly style?: JSX.CSSProperties | string;
}
```

## Comparison

### Paper Shaders

Effects, their options and the shader mount follow Paper Shaders, as Solid components in theme colors.

| Paper Shaders    | `@destack/shader` | Difference                     |
| ---------------- | ----------------- | ------------------------------ |
| React components | Solid components  |                                |
| CSS colors       | theme tokens      | colors follow the theme        |
| `speed`          | `speed`           | still under reduced motion     |
| none             | `fallback`        | shows where WebGL2 cannot draw |
