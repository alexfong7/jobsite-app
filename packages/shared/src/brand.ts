/**
 * Product naming and brand colours live here and only here. "BuildTandem" is the working name;
 * marketing concepts are still being evaluated, so colours are configuration, not code.
 * After changing colours run `npm run icons` to redraw the PNG app icons.
 */
export const BRAND = {
  name: 'BuildTandem',
  shortName: 'BuildTandem',
  tagline: 'Field and office records for contractors and subcontractors',
  colors: {
    accent: '#f2600c',            // buttons, active states, app icon
    accentInkLight: '#b4440a',    // accent-coloured text on light backgrounds (meets contrast)
    accentInkDark: '#ff8c4a',     // accent-coloured text on dark backgrounds
    accentSoftLight: '#fff0e6',   // tinted backgrounds
    accentSoftDark: '#2b1a0f',
    sidebar: '#15181c',           // desktop sidebar, phone status bar
    iconGlyph: '#ffffff',
  },
} as const;

/** CSS custom properties for the brand, injected into the page head. */
export function brandCss(c = BRAND.colors) {
  return `:root{--acc:${c.accent};--acc-ink:light-dark(${c.accentInkLight},${c.accentInkDark});--soft:light-dark(${c.accentSoftLight},${c.accentSoftDark});--side:${c.sidebar};--acc-shadow:${c.accent}66}`;
}

export function brandIconSvg(c = BRAND.colors) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${c.accent}"/><path d="M16 50V28l16-12 16 12v22M26 50V38h12v12" fill="none" stroke="${c.iconGlyph}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
