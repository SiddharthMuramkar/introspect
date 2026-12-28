import type { SimulationArchetype } from '@/lib/contracts';
import type { SimulatorAsset } from './another-way-simulators';
import type { NewView, TutorNoteTexts } from './view-checks';
import { drawnParts, type NewDiagramArrow, type NewDiagramBox } from './view-diagram-checks';

/** The estimate can come out this much lower than the page. */
export const HEIGHT_MARGIN_PX = 30;

/**
 * How tall a new view is when it opens (#167). The server can't measure a page, so this adds up the
 * line heights and paddings of the widget components at the width of the Lesson column. It is held to
 * the measured heights in `tests/visual/widget-heights.baseline.json`: when a widget's layout changes
 * and that baseline is saved again, `tests/ai/view-height.test.ts` tells you to change this too.
 */

/** Width of a widget in the Lesson column. It is the same at both laptop sizes. */
const COLUMN_PX = 712;
const PANEL_PADDING_PX = 21;

const CODE_GLYPH_EM = 0.52;
const CODE_CHIP_PADDING_EM = 1.12;

/** Glyph widths of the text face, in hundredths of an em. */
const GLYPH_WIDTHS: ReadonlyArray<readonly [number, string]> = [
  [25, "'’ (i)j!,.:;I}{[]l|"],
  [34, '`"-ft'],
  [42, '*r_/–“”'],
  [50, 'szL?gcvxy'],
  [54, 'kae<Jhnu'],
  [57, '$+0123456789=>FPS~Zbop'],
  [60, 'ETdqBRYK'],
  [67, 'AXUVN&DH#'],
  [76, 'CG%OwQ'],
  [84, 'mM@'],
  [100, 'W—'],
];
const GLYPH_EM = new Map(
  GLYPH_WIDTHS.flatMap(([width, chars]) => [...chars].map((char) => [char, width / 100] as const))
);
const glyphEm = (char: string) => GLYPH_EM.get(char) ?? 0.6;

/** Lines that a text takes when it wraps between words. */
function linesOf(text: string, widthPx: number, fontPx: number): number {
  // Real lines break a little before the edge.
  const widthEm = (widthPx / fontPx) * 0.96;
  let lines = 0;
  for (const paragraph of text.replace(/\*\*|__/g, '').split(/\n+/)) {
    if (!paragraph.trim()) continue;
    lines += 1;
    let used = 0;
    for (const piece of paragraph.match(/`[^`]*`|[^\s`]+|\s+/g) ?? []) {
      const width = piece.startsWith('`')
        ? (piece.length - 2) * CODE_GLYPH_EM + CODE_CHIP_PADDING_EM
        : [...piece].reduce((sum, char) => sum + glyphEm(char), 0);
      if (used > 0 && used + width > widthEm && piece.trim()) {
        lines += 1;
        used = 0;
      }
      used += width;
      while (used > widthEm && piece.trim()) {
        lines += 1;
        used -= widthEm;
      }
    }
  }
  return lines;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
/** Heights of stacked blocks. A block that isn't there is 0 and takes no gap. */
const stack = (gapPx: number, ...blocks: number[]) => {
  const shown = blocks.filter((height) => height > 0);
  return sum(shown) + gapPx * Math.max(0, shown.length - 1);
};

function headerHeight(title: string, subtitle: string | undefined, widthPx: number): number {
  return (
    linesOf(title, widthPx, 19) * 26.2 +
    (subtitle?.trim() ? 4 + linesOf(subtitle, Math.min(widthPx, 544), 15) * 22.5 : 0)
  );
}

/** The box "From your tutor". */
function tutorNoteHeight({ tutorAnnotation, explanationNote, hint }: TutorNoteTexts): number {
  const texts = [tutorAnnotation, explanationNote, hint && `Hint: ${hint}`].filter(
    (text): text is string => Boolean(text?.trim())
  );
  if (texts.length === 0) return 0;
  return 26 + 24 + sum(texts.map((text) => 8 + linesOf(text, COLUMN_PX - 35, 15) * 22.5));
}

/** Answer options of a walkthrough or a check, one under the other. */
const optionsHeight = (labels: readonly string[]) =>
  stack(10, ...labels.map((label) => 26 + Math.max(26, linesOf(label, 570, 15) * 22.5)));

const INNER_PX = COLUMN_PX - 2 * PANEL_PADDING_PX;

function walkthroughHeight(view: Extract<NewView, { kind: 'scenario_walkthrough' }>): number {
  const [stage] = view.input.stages;
  if (!stage) return 0;
  const prompt = stage.promptMarkdown ?? stage.prompt ?? '';
  const situation = stage.contextNote?.trim()
    ? 28 + linesOf(stage.contextNote, INNER_PX - 16, 13) * 19.5
    : 0;
  return (
    2 * PANEL_PADDING_PX +
    stack(
      16,
      stack(
        10,
        linesOf(stage.title ?? 'Stage 1', INNER_PX, 13) * 19.5,
        situation,
        linesOf(prompt, INNER_PX, 17) * 27.2 + 10 * (prompt.split(/\n{2,}/).length - 1)
      ),
      optionsHeight(stage.choices.map((choice) => choice.label)),
      44
    )
  );
}

function conceptCheckHeight(view: Extract<NewView, { kind: 'concept_check' }>): number {
  const { codeSnippet, options, prompt } = view.input;
  const code = codeSnippet?.trim()
    ? // The code box scrolls when it has more than 11 lines.
      51 +
      Math.min(
        288,
        20 +
          sum(codeSnippet.trimEnd().split('\n').map((l) => 24 * Math.max(1, Math.ceil(l.length / 75))))
      )
    : 0;
  return (
    2 * PANEL_PADDING_PX +
    20 +
    code +
    16 +
    linesOf(prompt, INNER_PX, 17) * 23.4 +
    16 +
    optionsHeight(options.map((option) => option.label)) +
    60
  );
}

function configHeight(view: Extract<NewView, { kind: 'config_inspector' }>): number {
  const { tabs } = view.input;
  let rows = 1;
  let used = 0;
  for (const tab of tabs) {
    const width = tab.label.length * 8.1 + 112;
    if (used > 0 && used + width > COLUMN_PX) {
      rows += 1;
      used = 0;
    }
    used += width;
  }
  const summary = tabs[0]?.summary?.trim() ? linesOf(tabs[0].summary, 544, 15) * 22.5 : 0;
  // The editor has a fixed height and scrolls. Under it: buttons and notes.
  return stack(12, rows * 47, summary, 339, 40) + 20 + 97;
}

/**
 * The rows of boxes, top to bottom, as `computeDagLayers` in the diagram component lays them out.
 * That file is client code, so it can't be called here.
 */
function layersOf(
  boxes: readonly NewDiagramBox[],
  arrows: readonly NewDiagramArrow[]
): NewDiagramBox[][] {
  const leadsTo = (from: string, to: string) => arrows.some((a) => a.from === from && a.to === to);

  const placed: string[] = [];
  let waiting = boxes.map((box) => box.id);
  while (waiting.length > 0) {
    const next =
      waiting.find((id) => !waiting.some((other) => other !== id && leadsTo(other, id))) ??
      waiting.find((id) => placed.some((other) => leadsTo(other, id))) ??
      waiting[0];
    placed.push(next);
    waiting = waiting.filter((id) => id !== next);
  }

  const depth = new Map<string, number>();
  for (const id of placed) {
    const above = arrows.flatMap((a) => (a.to === id && depth.has(a.from) ? [depth.get(a.from)! + 1] : []));
    depth.set(id, Math.max(0, ...above));
  }

  // Work that returns to a box stands above what that box does next.
  const isBack = arrows.map((a) => (depth.get(a.from) ?? 0) >= (depth.get(a.to) ?? 0));
  for (let pass = 0; pass < boxes.length + 2; pass += 1) {
    let moved = false;
    arrows.forEach((arrow, index) => {
      if (isBack[index] || !depth.has(arrow.from) || !depth.has(arrow.to)) return;
      const returned = arrows.flatMap((a, i) =>
        isBack[i] && i < index && a.to === arrow.from ? [depth.get(a.from)! + 1] : []
      );
      const wanted = Math.max(
        depth.get(arrow.from)! + 1,
        ...(leadsTo(arrow.to, arrow.from) ? [] : returned)
      );
      if (wanted > depth.get(arrow.to)!) {
        depth.set(arrow.to, wanted);
        moved = true;
      }
    });
    if (!moved) break;
  }

  const layers: NewDiagramBox[][] = [];
  for (const id of placed) {
    const box = boxes.find((candidate) => candidate.id === id)!;
    (layers[depth.get(id)!] ??= []).push(box);
  }
  return layers.filter(Boolean);
}

function flowHeight(boxes: readonly NewDiagramBox[], arrows: readonly NewDiagramArrow[]): number {
  const layers = layersOf(boxes, arrows);
  const layerOf = new Map(layers.flatMap((layer, i) => layer.map((box) => [box.id, i] as const)));
  const labelOf = new Map(boxes.map((box) => [box.id, box.label]));
  let height = 0;
  layers.forEach((layer, index) => {
    const columns = Math.min(layer.length, 4);
    const widthPx = (682 - 12 * (columns - 1)) / columns;
    const cells = layer.map((box) => {
      const down = arrows.filter(
        (a) => a.to === box.id && (layerOf.get(a.from) ?? index) < index
      );
      const back = arrows.filter((a) => a.from === box.id && (layerOf.get(a.to) ?? index + 1) <= index);
      const isSpine = columns === 1 && down.length === 1 && layers[index - 1]?.length === 1;
      return (
        (columns === 1 ? 18 : 39) +
        linesOf(box.label, widthPx - 50, 15) * 20.7 +
        (isSpine ? 0 : sum(down.map((a) => 24 + linesOf(a.label, widthPx - 24, 12) * 16.5))) +
        sum(
          back.map(
            (a) =>
              22 +
              linesOf(`Returns to ${labelOf.get(a.to) ?? ''}`, widthPx - 60, 12) * 16.5 +
              linesOf(a.label, widthPx - 44, 12) * 16.5
          )
        )
      );
    });
    for (let row = 0; row < cells.length; row += columns) {
      height += Math.max(...cells.slice(row, row + columns)) + (row > 0 ? 12 : 0);
    }
    const next = layers[index + 1];
    if (!next) return;
    const direct = arrows.filter(
      (a) => layerOf.get(a.from) === index && layerOf.get(a.to) === index + 1
    );
    if (direct.length === 0) height += 32;
    else if (direct.length > 1 || layer.length > 1 || next.length > 1) height += 18;
    else height += 28 + linesOf(direct[0].label, 640, 12) * 16.5;
  });
  return height;
}

function sequenceHeight(boxes: readonly NewDiagramBox[], arrows: readonly NewDiagramArrow[]): number {
  const perRow = Math.min(5, Math.max(1, boxes.length));
  const widthPx = (682 - 8 * (perRow - 1)) / perRow;
  const cells = boxes.map((box) => 40 + linesOf(box.label, widthPx - 44, 15) * 20.7);
  let top = 25;
  for (let row = 0; row < cells.length; row += perRow) {
    top += Math.max(...cells.slice(row, row + perRow)) + (row > 0 ? 8 : 0);
  }
  const labelOf = new Map(boxes.map((box) => [box.id, box.label]));
  const messages = arrows.map((arrow) => {
    const ends = `${labelOf.get(arrow.from) ?? ''} ---- ${labelOf.get(arrow.to) ?? ''} (returns earlier)`;
    return 22 + linesOf(ends, 600, 15) * 20.7 + linesOf(arrow.label, 600, 12) * 16.5;
  });
  return top + stack(10, ...messages);
}

function diagramHeight(view: Extract<NewView, { kind: 'architecture_diagram' }>): number {
  const { boxes, arrows } = drawnParts(view.input);
  const drawing =
    view.input.layout === 'sequence' ? sequenceHeight(boxes, arrows) : flowHeight(boxes, arrows);
  // Padding of the panel, then the line "Press any box or arrow to see what it does."
  return 30 + drawing + 12 + 20;
}

export interface OpeningHeight {
  /** The widget as a Step shows it: without its title and without the box "From your tutor". */
  bodyPx: number;
  /** The widget as a new view: with both. */
  totalPx: number;
}

/**
 * Authored opening body heights (with `hideHeader: true` and no `TutorNote`) measured in
 * `tests/visual/widget-heights.baseline.json` at both laptop sizes (1512x850 and 1728x990).
 */
const SIMULATOR_BASE_OPENING_PX: Readonly<Record<SimulationArchetype, number>> = {
  hook_lifecycle: 858,
  validation_retry: 999,
  agentic_loop: 1014,
  context_compaction: 1044,
  tool_choice_router: 1070,
};

/**
 * Opening height of a borrowed SimulationLab rendered under "Another way to see it",
 * which renders its `<h3>` title (`hideHeader: false`) plus optional `<TutorNote>` (`gap-6`).
 */
export function estimateSimulationOpeningHeight(
  asset: SimulatorAsset,
  notes: TutorNoteTexts = {}
): OpeningHeight {
  const bodyPx = SIMULATOR_BASE_OPENING_PX[asset.archetype];
  const titleLines = linesOf(asset.title, COLUMN_PX, 19);
  const extraTitlePx = titleLines * 26.2 + (asset.scenario_summary?.trim() ? 8 : 0);
  const notePx = tutorNoteHeight(notes);
  const extraNotePx = notePx > 0 ? 24 + notePx : 0;
  return {
    bodyPx,
    totalPx: bodyPx + extraTitlePx + extraNotePx,
  };
}

export function estimateOpeningHeight(view: NewView): OpeningHeight {
  switch (view.kind) {
    case 'scenario_walkthrough': {
      const drawnPx = walkthroughHeight(view);
      // "Decision 1 of 2" stands next to the title, or on its own line when there is no title.
      const header = headerHeight(view.input.title, view.input.subtitle, COLUMN_PX - 140);
      return {
        bodyPx: stack(20, 20, drawnPx),
        totalPx: stack(20, header, tutorNoteHeight(view.input), drawnPx),
      };
    }
    case 'architecture_diagram': {
      const bodyPx = diagramHeight(view);
      const header = headerHeight(view.input.title, view.input.subtitle, COLUMN_PX);
      return { bodyPx, totalPx: stack(12, header, tutorNoteHeight(view.input), bodyPx) };
    }
    case 'config_inspector': {
      const bodyPx = configHeight(view);
      const header = headerHeight(view.input.title, view.input.subtitle, 612);
      return { bodyPx, totalPx: stack(20, header, tutorNoteHeight(view.input), bodyPx) };
    }
    case 'concept_check': {
      const bodyPx = conceptCheckHeight(view);
      return { bodyPx, totalPx: bodyPx };
    }
  }
}
