import type { ControlRole, UiControl } from '../driver/uia-win32';
import type { NormalizedPoint } from '../shared/types';

export interface ClickRequest {
  elementId: number | null;
  /** null when the model gave no usable coordinates. */
  point: NormalizedPoint | null;
  label: string;
}

export type ClickTarget =
  | { kind: 'control'; control: UiControl }
  | { kind: 'point'; point: NormalizedPoint }
  | { kind: 'refuse'; message: string };

const STRONG = 0.8;
/** Distance on the 0..1000 grid within which a point and a control agree. */
const NEAR = 60;
/** Controls larger than this are clicked where the model pointed. */
const LARGE = { width: 260, height: 110 };

const ROLE_WORDS: Record<string, ControlRole[]> = {
  button: ['button', 'menuitem'],
  link: ['link'],
  tab: ['tab'],
  checkbox: ['checkbox'],
  field: ['edit', 'combobox'],
  input: ['edit', 'combobox'],
  box: ['edit', 'combobox', 'checkbox'],
  dropdown: ['combobox'],
  menu: ['menuitem', 'button'],
  option: ['radio', 'listitem', 'menuitem'],
  item: ['listitem', 'menuitem', 'treeitem'],
  icon: ['button', 'link']
};

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t && !['the', 'a', 'an', 'this', 'that'].includes(t));
}

/** Many apps put the value in the name: "Quality 30" is still the "Quality" slider. */
function withoutValue(name: string[], state: string | undefined, label: string[]): string[] {
  const value = tokens(/^(?:value|contains:) (.+)$/.exec(state ?? '')?.[1] ?? '');
  const rest = name.length - value.length;
  if (value.length === 0 || rest < 1 || value.every((t) => label.includes(t))) return name;
  return value.every((t, i) => name[rest + i] === t) ? name.slice(0, rest) : name;
}

/**
 * How well a control matches a label, 0..1. Words missing on either side cost
 * points: "Flights" is not "Search flights", and "Search tabs" is not "Search".
 */
export function matchScore(label: string, control: Pick<UiControl, 'name' | 'role' | 'state'>): number {
  const all = tokens(label);
  const name = withoutValue(tokens(control.name), control.state, all);
  if (name.length === 0 || all.length === 0) return 0;
  if (name.join(' ') === all.join(' ')) return 1;
  // "Search button": a role word describes the control unless it is in its name.
  const roles = all.filter((t) => t in ROLE_WORDS && !name.includes(t));
  const wanted = all.filter((t) => !roles.includes(t));
  if (wanted.length === 0) return 0;
  const hits = wanted.filter((t) => name.includes(t)).length;
  const overlap = (2 * hits) / (wanted.length + name.length);
  const roleFits = roles.length === 0 || roles.some((r) => ROLE_WORDS[r].includes(control.role));
  return overlap * (roleFits ? 1 : 0.85);
}

function contains(control: UiControl, p: NormalizedPoint): boolean {
  const { x, y, width, height } = control.rect;
  return p.x >= x && p.x <= x + width && p.y >= y && p.y <= y + height;
}

/** 0 inside the control, otherwise the distance to its edge. */
function distance(control: UiControl, p: NormalizedPoint): number {
  const { x, y, width, height } = control.rect;
  const dx = Math.max(x - p.x, 0, p.x - (x + width));
  const dy = Math.max(y - p.y, 0, p.y - (y + height));
  return Math.hypot(dx, dy);
}

function area(control: UiControl): number {
  return control.rect.width * control.rect.height;
}

/** The small control under a point; big containers say nothing about the target. */
export function smallestControlAt(controls: UiControl[], point: NormalizedPoint): UiControl | null {
  return (
    controls
      .filter((c) => contains(c, point) && c.rect.width <= LARGE.width && c.rect.height <= LARGE.height)
      .sort((a, b) => area(a) - area(b))[0] ?? null
  );
}

function describe(controls: UiControl[]): string {
  return controls.slice(0, 5).map((c) => `#${c.id} [${c.role}] "${c.name}" at (${c.x}, ${c.y})`).join('; ');
}

/** The one control that carries this label, or null when none or several do. */
export function uniqueMatch(controls: UiControl[], label: string, minimum = STRONG): UiControl | null {
  const scored = controls
    .map((control) => ({ control, score: matchScore(label, control) }))
    .filter((s) => s.score >= minimum)
    .sort((a, b) => b.score - a.score);
  if (scored.length === 0) return null;
  if (scored.length > 1 && scored[1].score === scored[0].score) return null;
  return scored[0].control;
}

/** Decides what a click means before anything is touched. */
export function resolveClick(
  request: ClickRequest,
  byId: (id: number) => UiControl | null,
  controls: UiControl[]
): ClickTarget {
  const { elementId, point } = request;
  const label = tokens(request.label).join(' ') === 'target' ? '' : request.label.trim();

  if (elementId !== null) {
    const control = byId(elementId);
    if (control) {
      const agrees =
        !label ||
        tokens(control.name).length === 0 || // a symbol such as "×"
        matchScore(label, control) >= 0.35 ||
        (point !== null && contains(control, point));
      if (agrees) return { kind: 'control', control };
      const other = uniqueMatch(controls, label);
      if (other) return { kind: 'control', control: other };
      return {
        kind: 'refuse',
        message: `Not clicked: element_id ${elementId} is "${control.name}", not "${label}". If that is the right one, repeat with label "${control.name}"; otherwise use the right id, or x and y.`
      };
    }
    if (!point && !label) {
      return { kind: 'refuse', message: `Not clicked: there is no element_id ${elementId}.` };
    }
  }

  if (point) {
    const near = label
      ? controls
          .map((control) => ({ control, score: matchScore(label, control), away: distance(control, point) }))
          .filter((c) => c.away <= NEAR && c.score >= (c.away === 0 ? 0.5 : STRONG))
          .sort((a, b) => a.away - b.away || b.score - a.score || area(a.control) - area(b.control))
      : [];
    if (near.length > 0) {
      const { control } = near[0];
      const large = control.rect.width > LARGE.width || control.rect.height > LARGE.height;
      // Snapping to the middle of a big area would leave the spot that was meant.
      return large && contains(control, point) ? { kind: 'point', point } : { kind: 'control', control };
    }
    // An exact name elsewhere beats a point that hits no control at all.
    if (label && !controls.some((c) => contains(c, point))) {
      const exact = uniqueMatch(controls, label, 1);
      if (exact) return { kind: 'control', control: exact };
    }
    return { kind: 'point', point };
  }

  if (!label) {
    return { kind: 'refuse', message: 'Not clicked: give an element_id, or x and y, for the target.' };
  }
  const match = uniqueMatch(controls, label);
  if (match) return { kind: 'control', control: match };
  const similar = controls
    .map((control) => ({ control, score: matchScore(label, control) }))
    .filter((s) => s.score >= 0.35)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.control);
  return {
    kind: 'refuse',
    message: similar.length
      ? `Not clicked: "${label}" is not clear. Candidates: ${describe(similar)}. Use an element_id.`
      : `Not clicked: no control named "${label}". Give x and y from the screenshot.`
  };
}
