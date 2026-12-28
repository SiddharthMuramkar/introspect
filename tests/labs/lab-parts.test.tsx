import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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
});
