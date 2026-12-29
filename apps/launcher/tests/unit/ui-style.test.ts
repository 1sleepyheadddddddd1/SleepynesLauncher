import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

// Guards the Inventory look: what the style sheets may not use, and that text stays readable.
const stylesDir = path.resolve(__dirname, '..', '..', 'src', 'renderer', 'src', 'styles');
const css = (f: string) => fs.readFileSync(path.join(stylesDir, f), 'utf8');
const BANNED = /backdrop-filter|blur\(|gradient\(|text-transform|letter-spacing|border-radius/;

/** WCAG 2 contrast ratio of two #rrggbb colours. */
function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

test('new style sheets use none of the old look', () => {
  for (const f of fs.readdirSync(stylesDir)) expect(css(f), f).not.toMatch(BANNED);
});
test('every accent carries white text', () => {
  const accents = [...css('tokens.css').matchAll(/--accent:\s*(#[0-9a-f]{6})/g)].map((m) => m[1]!);
  expect(new Set(accents)).toEqual(new Set(['#6148b8', '#2f62b5', '#1f7d6d', '#b03a6c', '#a8651a']));
  for (const a of accents) expect(contrast('#ffffff', a), a).toBeGreaterThanOrEqual(4.5);
});
test('text colours are readable where the spec uses them', () => {
  const v = (n: string) => css('tokens.css').match(new RegExp(`--${n}:\\s*(#[0-9a-f]{6})`))![1]!;
  for (const ink of ['ink', 'ink-2', 'ink-error', 'ink-warn', 'ink-good', 'ink-link']) expect(contrast(v(ink), v('panel')), ink).toBeGreaterThanOrEqual(4.5);
  for (const ink of ['ink', 'ink-error']) expect(contrast(v(ink), v('server-slot')), ink).toBeGreaterThanOrEqual(4.5);
  for (const face of ['stone', 'field', 'slot', 'danger']) expect(contrast('#ffffff', v(face)), face).toBeGreaterThanOrEqual(4.5);
});
test('nothing of the old look is left in the screens', () => {
  const root = path.dirname(stylesDir);
  expect(fs.existsSync(path.join(root, 'styles.css')), 'the old styles.css').toBe(false);
  const screens = fs.readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx'));
  const leftovers = screens.flatMap((f) =>
    fs
      .readFileSync(path.join(root, f), 'utf8')
      .split('\n')
      .flatMap((line, i) => (/\bglass\b|eyebrow|status-pill| · |→/.test(line) ? [`${f}:${i + 1} ${line.trim()}`] : [])),
  );
  expect(leftovers).toEqual([]);
});
