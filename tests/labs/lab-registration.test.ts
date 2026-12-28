import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CCAF_COMPONENT_APIS } from '@/lib/a2ui/ccaf-catalog-shared';
import { WIDGET_KINDS } from '@/lib/content/schemas';
import { LAB_WIDGET_KINDS } from '@/lib/labs/kinds';
import { RequestLabSchema, WhatIfLabSchema } from '@/lib/labs/lab-schemas';
import { LAB_FORMS } from '@/lib/labs/registry';
import { LAB_SAMPLES } from './lab-samples';

const read = (file: string) => fs.readFileSync(path.resolve(process.cwd(), file), 'utf8');

describe('Registration of the lab kinds (#138)', () => {
  it('is complete: content, components, forms and samples', () => {
    expect(WIDGET_KINDS).toEqual(expect.arrayContaining([...LAB_WIDGET_KINDS]));
    expect(CCAF_COMPONENT_APIS.map((api) => api.name)).toEqual(
      expect.arrayContaining(['RequestLab', 'WhatIfLab'])
    );
    const schemaForms = (schema: { options: readonly { shape: { form: { value: string } } }[] }) =>
      schema.options.map((option) => option.shape.form.value).sort();
    expect(Object.keys(LAB_FORMS.request_lab).sort()).toEqual(schemaForms(RequestLabSchema as never));
    expect(Object.keys(LAB_FORMS.what_if_lab).sort()).toEqual(schemaForms(WhatIfLabSchema as never));
    for (const forms of Object.values(LAB_FORMS)) {
      for (const [name, form] of Object.entries(forms)) {
        expect(form.form).toBe(name);
        expect(LAB_SAMPLES).toHaveProperty(name);
      }
    }
  });

  it('gives the Tutor no tool that opens a lab', () => {
    for (const file of ['src/lib/ai/tutor-turn-engine.ts', 'src/lib/ai/tool-call-repair.ts']) {
      expect(read(file)).not.toMatch(/request_lab|what_if_lab|RequestLab|WhatIfLab|compileLabSurface/);
    }
    expect(read('src/lib/ai/compaction.ts')).not.toMatch(/open_(?:request|what_if)_lab/);
  });

  it('keeps zod out of the files that the browser loads', () => {
    for (const forms of ['request-lab', 'what-if-lab']) {
      const dir = path.join('src/lib/labs', forms);
      for (const form of fs.readdirSync(path.resolve(process.cwd(), dir))) {
        const source = read(path.join(dir, form, 'evaluate.ts'));
        expect(source).not.toMatch(/from 'zod'/);
        expect(source).not.toMatch(/import (?!type)[^;]*schema'/);
      }
    }
  });
});
