# @destack/shader

Draw fragment shader effects in views, colored by the theme.

## Overview

`@destack/shader` is Paper Shaders for Solid: ready-made effects, custom fragment shaders, and theme colors that follow the person's theme.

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

`Shader` draws a fragment shader in WebGL2, held still where the person reduces motion, and a theme token can color a uniform.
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

Its properties set the source, the uniforms, time and resolution.

| Property                         | What it is                                                     |
| -------------------------------- | -------------------------------------------------------------- |
| `fragmentShader`                 | the GLSL ES 3.0 source                                         |
| `uniforms`                       | numbers, vectors, CSS colors, theme tokens or images, by name  |
| `speed`, `frame`                 | the speed of time, 0 to hold a frame, and the time drawn in ms |
| `minPixelRatio`, `maxPixelCount` | the render resolution's bounds                                 |
| `resolution`                     | whether slow frames lower the resolution                       |
| `mipmaps`                        | the image uniforms that get mipmaps                            |
| `fallback`, `onFailure`          | what shows, and who hears, where the shader can't draw         |

## Comparison

### Paper Shaders

Effects, their options and the shader mount follow Paper Shaders.

| Paper Shaders    | `@destack/shader` | Difference                                     |
| ---------------- | ----------------- | ---------------------------------------------- |
| React components | Solid components  | The same effects and options.                  |
| CSS colors       | theme tokens      | Colors follow the person's theme.              |
| `speed`          | `speed`           | Every effect holds still under reduced motion. |
| none             | `fallback`        | Shows where WebGL2 can't draw.                 |
