'use client';

import type { ComponentType } from 'react';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { isRecord, resolveStatePath, useDataModelSlice } from '../shared';
import { BuildView } from './BuildView';
import { OrderView } from './OrderView';
import { SizeView } from './SizeView';
import { TurnsView } from './TurnsView';

const VIEW_BY_FORM: Record<string, ComponentType<{ context: ComponentContext }>> = {
  build: BuildView,
  order: OrderView,
  size: SizeView,
  turns: TurnsView,
};

/** Request Lab: shows the form that the content picked. */
export function RequestLabView({ context }: { context: ComponentContext }) {
  const statePath = resolveStatePath(context.componentModel.properties.statePath, '/requestLab');
  const lab = useDataModelSlice<unknown>(context, `${statePath}/lab`);
  const form = isRecord(lab) && typeof lab.form === 'string' ? lab.form : '';
  const View = Object.hasOwn(VIEW_BY_FORM, form) ? VIEW_BY_FORM[form] : null;
  return View && <View context={context} />;
}
