import type { LabWidgetKind } from './kinds';
import type { AnyLabForm } from './shared/form';
import { buildForm } from './request-lab/build/server';
import { orderForm } from './request-lab/order/server';
import { sizeForm } from './request-lab/size/server';
import { turnsForm } from './request-lab/turns/server';
import { changeAFactForm } from './what-if-lab/change-a-fact/server';
import { guessAndRunForm } from './what-if-lab/guess-and-run/server';

/** Every form of every lab kind. A new form is one folder, one line here and one in the schema. */
export const LAB_FORMS: Record<LabWidgetKind, Record<string, AnyLabForm>> = {
  request_lab: {
    turns: turnsForm,
    build: buildForm,
    size: sizeForm,
    order: orderForm,
  },
  what_if_lab: {
    guess_and_run: guessAndRunForm,
    change_a_fact: changeAFactForm,
  },
};

export function getLabForm(kind: LabWidgetKind, form: unknown): AnyLabForm {
  const forms = LAB_FORMS[kind];
  if (typeof form !== 'string' || !Object.hasOwn(forms, form)) {
    throw new Error(`Unknown form "${String(form)}" for ${kind}`);
  }
  return forms[form];
}
