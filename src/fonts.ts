// Bundled open-source fonts (SIL OFL) so text renders identically offline,
// in the preview and in the exported video.
import '@fontsource/inter/400.css';
import '@fontsource/inter/700.css';
import '@fontsource/inter/400-italic.css';
import '@fontsource/inter/700-italic.css';
import '@fontsource/anton/400.css';
import '@fontsource/bebas-neue/400.css';
import '@fontsource/pacifico/400.css';
import '@fontsource/playfair-display/400.css';
import '@fontsource/playfair-display/700.css';
import '@fontsource/playfair-display/400-italic.css';
import '@fontsource/playfair-display/700-italic.css';
import '@fontsource/roboto-mono/400.css';
import '@fontsource/roboto-mono/700.css';
import '@fontsource/permanent-marker/400.css';

export interface FontOption {
  family: string;
  label: string;
  bold: boolean;
  italic: boolean;
}

export const FONT_OPTIONS: FontOption[] = [
  { family: 'Inter', label: 'Inter', bold: true, italic: true },
  { family: 'Anton', label: 'Anton', bold: false, italic: false },
  { family: 'Bebas Neue', label: 'Bebas Neue', bold: false, italic: false },
  { family: 'Playfair Display', label: 'Playfair Display', bold: true, italic: true },
  { family: 'Pacifico', label: 'Pacifico', bold: false, italic: false },
  { family: 'Permanent Marker', label: 'Permanent Marker', bold: false, italic: false },
  { family: 'Roboto Mono', label: 'Roboto Mono', bold: true, italic: false },
];

export function fontOption(family: string): FontOption {
  return FONT_OPTIONS.find((f) => f.family === family) ?? FONT_OPTIONS[0];
}
