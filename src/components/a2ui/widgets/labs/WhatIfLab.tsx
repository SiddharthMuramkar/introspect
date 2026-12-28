'use client';

import type { ComponentType } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { isRecord, resolveStatePath, useDataModelSlice } from '../shared';
import { ChangeAFactView } from './ChangeAFactView';
import { GuessAndRunView } from './GuessAndRunView';

const VIEW_BY_FORM: Record<string, ComponentType<{ context: ComponentContext }>> = {
  change_a_fact: ChangeAFactView,
  guess_and_run: GuessAndRunView,
};

/** What-if Lab: shows the form that the content picked. */
export function WhatIfLabView({ context }: { context: ComponentContext }) {
  const statePath = resolveStatePath(context.componentModel.properties.statePath, '/whatIfLab');
  const lab = useDataModelSlice<unknown>(context, `${statePath}/lab`);
  const form = isRecord(lab) && typeof lab.form === 'string' ? lab.form : '';
  const View = Object.hasOwn(VIEW_BY_FORM, form) ? VIEW_BY_FORM[form] : null;
  return View && <View context={context} />;
}
