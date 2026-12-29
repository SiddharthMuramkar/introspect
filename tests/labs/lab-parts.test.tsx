import fs from 'node:fs';
import path from 'node:path';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { highlightCodeLine } from '@/components/a2ui/widgets/shared';
import {
  ApiErrorBox,
  ClaudeRepliesBox,
  ProgramSendsBox,
  ResultBox,
  ResultRows,
  SizeLine,
} from '@/components/a2ui/widgets/labs/boxes';
import {
  ActionCards,
  ControlGroup,
  ControlsPanel,
  OptionCards,
  SettingsControls,
  TickCards,
} from '@/components/a2ui/widgets/labs/controls';
import {
  AskAboutButton,
  GoalLine,
  LabActions,
  LabFrame,
  MoveButtons,
} from '@/components/a2ui/widgets/labs/LabFrame';
import type { Lab } from '@/components/a2ui/widgets/labs/use-lab';

const html = (node: ReactNode) => renderToStaticMarkup(<>{node}</>);
const LAB: Lab<unknown, unknown, { type: string }> = {
  surfaceId: 'stage_asset_x',
  title: 'Counting',
  state: { citations: [1] },
  screen: {},
  draft: {},
  completed: false,
  actionCount: 0,
  busy: false,
  error: null,
  announcement: 'New reply.',
  setDraft: () => {},
  act: async () => {},
  reset: async () => {},
  announce: () => {},
};

describe('Shared parts of the lab forms (#138)', () => {
  it('numbers the lines of all parts together and names each part', () => {
    const out = html(
      <ProgramSendsBox
        parts={[
          { id: 'a', name: "Ana's message", detail: 'about 50,000', code: '{\n}' },
          { id: 'b', code: '{ "x": 1 }', actions: <MoveButtons name="B" canMoveUp canMoveDown={false} onMove={() => {}} /> },
        ]}
      />
    );
    expect(out).toContain('Your program sends');
    expect(out).toContain('3 lines');
    expect(out).toContain('about 50,000');
    expect(out).toContain('aria-label="Up: B"');
    expect(out).toMatch(/aria-label="Down: B" disabled=""/);
  });

  it('marks a reply as an example and shows an error as "The API refuses"', () => {
    const reply = html(<ClaudeRepliesBox code="{}" />);
    expect(reply).toContain('Example reply');
    expect(reply).not.toContain('1 line');
    expect(html(<ApiErrorBox code="messages.2: missing" why="It is missing." />)).toMatch(
      /The API refuses.*messages\.2: missing.*It is missing\./
    );
  });

  it('shows the rows without marks before the first run', () => {
    const row = { id: 'r', title: 'Job', detail: null };
    expect(html(<ResultRows rows={[{ ...row, outcome: null }]} />)).not.toMatch(/Right|Wrong|data-right/);
    const after = html(
      <ResultRows rows={[{ ...row, outcome: { right: false, text: 'Stopped.', changed: true } }]} />
    );
    expect(after).toMatch(/Wrong: .*Job.*Changed.*Stopped\./);
    expect(html(<ResultBox tone="neutral" line="Run again" />)).toContain('data-tone="neutral"');
  });

  it('shows the size with a bar that screen readers can read', () => {
    expect(html(<SizeLine tokens={52_000} limit={200_000} />)).toMatch(
      /About 52,000 of 200,000 tokens.*aria-valuenow="52000".*width:26%/
    );
  });

  it('gives every group of controls a legend and shows a wrong number with its message', () => {
    const out = html(
      <ControlsPanel>
        <SettingsControls
          controls={[
            { type: 'number', id: 'limit', label: 'Limit on rounds', min: 1, max: 50, start: 3, error: 'Enter a whole number from 1 to 50.', ranges: [] },
            { type: 'options', id: 'end', label: 'At the end', start: 'a', options: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }] },
          ]}
          settings={{ limit: '51', end: 'b' }}
          onChange={() => {}}
        />
        <ControlGroup label="What do you think will happen?">
          <TickCards options={[{ id: 't', label: 'Piece' }]} values={['t']} onToggle={() => {}} />
        </ControlGroup>
      </ControlsPanel>
    );
    expect(out.match(/<legend/g)).toHaveLength(2);
    expect(out).toMatch(/aria-invalid="true"/);
    expect(out).toContain('Enter a whole number from 1 to 50.');
    expect(out).toMatch(/type="checkbox" checked=""/);
  });

  it('says a letter and the tag of an answer in words', () => {
    const out = html(
      <ActionCards
        label="Answers"
        cards={[{ id: 'a', text: 'An error', letter: 'A', checked: false, result: 'right', tag: 'Best answer now' }]}
        onChoose={() => {}}
      />
    );
    expect(out).toMatch(/role="radiogroup" aria-label="Answers"/);
    expect(out).toMatch(/Option A: .*An error.*Best answer now/);
  });

  it('puts goal, buttons, sources and the live region in one frame, without the name of the kind', () => {
    const out = html(
      <LabFrame lab={LAB} testId="request-lab-widget">
        <GoalLine text="Reach `three`." reached />
        <LabActions lab={LAB} label="Send to Claude" busyLabel="Sending" actionType="send" canAct={false} />
        <AskAboutButton lab={LAB} prompt="Explain this result." />
      </LabFrame>
    );
    expect(out).toMatch(/data-reached="true".*Goal reached:.*<code/);
    expect(out).toMatch(/disabled=""[^>]*>Send to Claude/);
    expect(out).toContain('Ask about this');
    expect(out).toMatch(/role="status".*New reply\./);
    expect(out).not.toMatch(/Request Lab|What-if Lab/);
    expect(html(<LabActions lab={{ ...LAB, busy: true }} label="Run" busyLabel="Running" actionType="run" canAct />)).toMatch(
      /Running/
    );
  });

  it('supports plain-text code parts and narrows JSON highlighting to JSON tokens (#170)', () => {
    const plainLine = "You answer for Pinewood Campsite. Don't promise a pitch in the guest's north field.";
    const plainOut = html(
      <ProgramSendsBox
        parts={[
          { id: 'tools', name: 'Tool definitions', code: '{ "name": "find_pitch", "active": true }' },
          { id: 'rules', name: 'Rules', code: plainLine, language: 'plain' },
        ]}
      />
    );
    // Plain-text part has zero syntax-highlight spans inside its <code> element.
    const rulesPart = plainOut.slice(plainOut.indexOf('data-testid="lab-part-rules"'));
    expect(rulesPart).not.toMatch(/text-role-agent|text-ok|text-role-policy/);
    expect(rulesPart).toContain('Pinewood Campsite');

    // Even in JSON mode, English keywords and apostrophes are not mis-colored as JS syntax.
    const jsonHighlighted = html(highlightCodeLine(plainLine, 'json'));
    expect(jsonHighlighted).not.toContain('text-role-agent');
    expect(jsonHighlighted).not.toContain('text-ok');

    // Valid JSON tokens still highlight properly in JSON mode.
    const validJson = html(highlightCodeLine('{ "count": 42, "ok": true, "msg": "hi" }', 'json'));
    expect(validJson).toContain('text-code-ink');
    expect(validJson).toContain('text-role-policy');
    expect(validJson).toContain('text-role-agent');
    expect(validJson).toContain('text-ink');
  });

  it('renders one-line compact ResultRows automatically for 5+ rows without detail (#163)', () => {
    const sevenRows = Array.from({ length: 7 }, (_, i) => ({
      id: `family_${i + 1}`,
      title: `Family ${i + 1}`,
      detail: null,
      outcome: { right: i < 4, text: i < 4 ? 'Got 1 invitation.' : 'Got none.', changed: i === 0 },
    }));
    const compactOut = html(<ResultRows rows={sevenRows} />);
    expect(compactOut).toContain('py-2');
    expect(compactOut).not.toContain('py-3');
    expect(compactOut).not.toContain('<p class="mt-1');
    expect(compactOut).toContain('Family 1');
    expect(compactOut).toContain('Got 1 invitation.');
    expect(compactOut).toContain('Changed');

    // 4 or fewer rows keep the multi-line layout.
    const fourOut = html(<ResultRows rows={sevenRows.slice(0, 4)} />);
    expect(fourOut).toContain('py-3');
    expect(fourOut).toContain('<p class="mt-1');
  });

  it('groups joined unlabeled tick controls inside the same fieldset legend as their parent control (#163)', () => {
    const out = html(
      <ControlsPanel>
        <SettingsControls
          controls={[
            {
              type: 'options',
              id: 'cause_1_cat',
              label: 'A colleague is saving the same list right now',
              start: 'business',
              one_row: true,
              options: [
                { id: 'transient', label: 'transient' },
                { id: 'business', label: 'business' },
              ],
            },
            {
              type: 'ticks',
              id: 'cause_1_retry',
              joined: true,
              ticks: [{ id: 'retry_1', label: 'Trying again can help', start: false }],
            },
            {
              type: 'options',
              id: 'cause_2_cat',
              label: 'No right to lend out the grand piano',
              start: 'business',
              one_row: true,
              options: [
                { id: 'permission', label: 'permission' },
                { id: 'business', label: 'business' },
              ],
            },
            {
              type: 'ticks',
              id: 'cause_2_retry',
              joined: true,
              ticks: [{ id: 'retry_2', label: 'Trying again can help', start: false }],
            },
          ]}
          settings={{
            cause_1_cat: 'business',
            cause_1_retry: { retry_1: false },
            cause_2_cat: 'business',
            cause_2_retry: { retry_2: false },
          }}
          onChange={() => {}}
        />
      </ControlsPanel>
    );
    const fieldsets = out.match(/<fieldset[\s\S]*?<\/fieldset>/g) ?? [];
    expect(fieldsets).toHaveLength(2);
    expect(fieldsets[0]).toContain('A colleague is saving the same list right now');
    expect(fieldsets[0]).toContain('data-testid="lab-control-cause_1_cat"');
    expect(fieldsets[0]).toContain('data-testid="lab-control-cause_1_retry"');
    expect(fieldsets[0]).toContain('data-testid="lab-tick-retry_1"');
    expect(fieldsets[1]).toContain('No right to lend out the grand piano');
    expect(fieldsets[1]).toContain('data-testid="lab-control-cause_2_cat"');
    expect(fieldsets[1]).toContain('data-testid="lab-control-cause_2_retry"');
    expect(fieldsets[1]).toContain('data-testid="lab-tick-retry_2"');
  });

  it('supports outer Quick check panel styling on LabFrame (#164) and preserves right/wrong styling on disabled unchecked choices', () => {
    const plainFrame = html(
      <LabFrame lab={LAB} testId="what-if-lab-widget">
        <GoalLine text="Goal" />
      </LabFrame>
    );
    expect(plainFrame).not.toMatch(/class="[^"]*\bpanel\b/);

    const panelFrame = html(
      <LabFrame lab={LAB} testId="what-if-lab-widget" panel>
        <GoalLine text="Click the sentence that decides." />
      </LabFrame>
    );
    expect(panelFrame).toMatch(/class="[^"]*\bpanel p-4 sm:p-5\b/);

    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/app/globals.css'), 'utf8');
    const disabledRule = css.match(/\.choice:has\(:disabled\):not\(:has\(:checked\)\)[^{]*/)?.[0];
    expect(disabledRule).toContain(':not([data-result])');
    expect(css).toContain('.choice[data-result="right"]');
    expect(css).toContain('.choice[data-result="wrong"]');
    expect(css).toContain('.choice[data-result="tried"]');
    expect(css).toContain('.choice[data-result="missed"]');
  });

  it('softens disabled checked OptionCards and TickCards with opacity-80 (#33)', () => {
    const disabledTicks = html(
      <TickCards
        options={[
          { id: 'a', label: 'Selected piece' },
          { id: 'b', label: 'Unselected piece' },
        ]}
        values={['a']}
        disabled
        onToggle={() => {}}
      />
    );
    const tickA = disabledTicks.match(/<label[^>]*data-testid="lab-option-a"[^>]*>/)?.[0] ?? '';
    const tickB = disabledTicks.match(/<label[^>]*data-testid="lab-option-b"[^>]*>/)?.[0] ?? '';
    expect(tickA).toContain('opacity-80');
    expect(tickB).not.toContain('opacity-80');

    const enabledTicks = html(
      <TickCards
        options={[{ id: 'a', label: 'Selected piece' }]}
        values={['a']}
        onToggle={() => {}}
      />
    );
    expect(enabledTicks).not.toContain('opacity-80');

    const disabledOptions = html(
      <OptionCards
        options={[
          { id: 'x', label: 'Picked' },
          { id: 'y', label: 'Other' },
        ]}
        value="x"
        disabled
        onChange={() => {}}
      />
    );
    const optX = disabledOptions.match(/<label[^>]*data-testid="lab-option-x"[^>]*>/)?.[0] ?? '';
    const optY = disabledOptions.match(/<label[^>]*data-testid="lab-option-y"[^>]*>/)?.[0] ?? '';
    expect(optX).toContain('opacity-80');
    expect(optY).not.toContain('opacity-80');
  });

  it('renders ResultBox heading as text-body font-semibold for non-neutral banners with why, keeping neutral Run again text-ui font-medium (#42)', () => {
    const rightOut = html(
      <ResultBox tone="right" line="Both went right." why="Every case finished safely." />
    );
    const rightHeading = rightOut.match(/<p class="[^"]*">Both went right\.<\/p>/)?.[0] ?? '';
    expect(rightHeading).toContain('text-body font-semibold');

    const wrongOut = html(
      <ResultBox
        tone="wrong"
        line="Only one went right."
        why="One case stopped early."
      />
    );
    const wrongHeading = wrongOut.match(/<p class="[^"]*">Only one went right\.<\/p>/)?.[0] ?? '';
    expect(wrongHeading).toContain('text-body font-semibold');

    const neutralOut = html(<ResultBox tone="neutral" line="Run again" />);
    const neutralHeading = neutralOut.match(/<p class="[^"]*">Run again<\/p>/)?.[0] ?? '';
    expect(neutralHeading).toContain('font-medium');
    expect(neutralHeading).not.toContain('text-body');
    expect(neutralHeading).not.toContain('font-semibold');
  });

  it('aligns pre-run ResultRows flush without icon slot or left accent border, restoring both after run (#47)', () => {
    const preRun = html(
      <ResultRows rows={[{ id: 'r1', title: 'Water six greenhouses', detail: null, outcome: null }]} />
    );
    const preLi = preRun.match(/<li[^>]*data-testid="lab-row-r1"[^>]*>[\s\S]*?<\/li>/)?.[0] ?? '';
    expect(preLi).not.toContain('border-l-[3px]');
    expect(preLi).not.toContain('size-5');
    expect(preLi).toContain('px-4');
    expect(preLi).toContain('sm:px-5');

    const postRun = html(
      <ResultRows
        rows={[
          {
            id: 'r1',
            title: 'Water six greenhouses',
            detail: null,
            outcome: { right: true, text: 'Finished.', changed: false },
          },
        ]}
      />
    );
    const postLi = postRun.match(/<li[^>]*data-testid="lab-row-r1"[^>]*>[\s\S]*?<\/li>/)?.[0] ?? '';
    expect(postLi).toContain('border-l-[3px]');
    expect(postLi).toContain('size-5');
  });

  it('places CodeBox vertical padding outside scroll container, groups non-scrolling named parts with mt-2, and adds hanging indent on indented code lines (#43, #44, #46, #62)', () => {
    const out = html(
      <ProgramSendsBox
        parts={[
          { id: 'first', name: 'Rules', code: '{\n    "text": "Indented line"\n}' },
          { id: 'second', name: 'Guest', code: '  "role": "user"' },
        ]}
      />
    );
    // py-2.5 wraps the scrollable [data-code-block="true"] div, which uses max-h-[336px] without py-2.5
    expect(out).toMatch(/<div class="py-2\.5"><div role="region" data-code-block="true"/);
    const scrollTag = out.match(/<div role="region" data-code-block="true"[^>]*>/)?.[0] ?? '';
    expect(scrollTag).toContain('max-h-[336px]');
    expect(scrollTag).not.toContain('py-2.5');
    expect(out).toContain('data-code-row="true"');

    // Non-scrolling CodeBox separates subsequent named parts with mt-2
    const firstPartTag = out.match(/<div[^>]*data-testid="lab-part-first"[^>]*>/)?.[0] ?? '';
    const secondPartTag = out.match(/<div[^>]*data-testid="lab-part-second"[^>]*>/)?.[0] ?? '';
    expect(firstPartTag).not.toContain('mt-2');
    expect(secondPartTag).toContain('mt-2');

    // followNewest CodeBox does not add mt-2 between parts
    const followOut = html(
      <ProgramSendsBox
        followNewest
        parts={[
          { id: 'm1', name: 'Turn 1', code: '{}' },
          { id: 'm2', name: 'Turn 2', code: '{}' },
        ]}
      />
    );
    const followPart2 = followOut.match(/<div[^>]*data-testid="lab-part-m2"[^>]*>/)?.[0] ?? '';
    expect(followPart2).not.toContain('mt-2');

    // Hanging indent on indented lines without modifying the raw spaces in line text
    expect(out).toContain('style="padding-left:4ch;text-indent:-4ch"');
    expect(out).toContain('style="padding-left:2ch;text-indent:-2ch"');
    expect(out).toMatch(/<code class="[^"]*"><span[^>]*>\{<\/span><\/code>/);
    expect(out).toMatch(/style="padding-left:4ch;text-indent:-4ch"[^>]*>    /);
  });
});
