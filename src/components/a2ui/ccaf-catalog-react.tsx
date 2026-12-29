'use client';

import type { CSSProperties, ReactNode } from 'react';
import {
  createBinderlessComponentImplementation,
  type ReactComponentImplementation,
} from '@a2ui/react';
import {
  Catalog,
  type ComponentApi,
  type ComponentContext,
  type FunctionImplementation,
} from '@a2ui/web_core/v1_0';
import {
  ArchitectureDiagramApi,
  CCAF_CATALOG_ID,
  ConceptCheckApi,
  ConfigInspectorApi,
  DebriefSummaryApi,
  RequestLabApi,
  ScenarioWalkthroughApi,
  SimulationLabApi,
  WhatIfLabApi,
} from '@/lib/a2ui/ccaf-catalog-shared';
import { ArchitectureDiagramView } from './widgets/ArchitectureDiagram';
import { ConceptCheckView } from './widgets/ConceptCheck';
import { ConfigInspectorView } from './widgets/ConfigInspector';
import { DebriefSummaryView } from './widgets/DebriefSummary';
import { RequestLabView } from './widgets/labs/RequestLab';
import { WhatIfLabView } from './widgets/labs/WhatIfLab';
import { ScenarioWalkthroughView } from './widgets/ScenarioWalkthrough';
import { SimulationLabView } from './widgets/SimulationLab';

export {
  useWidgetCallbacks,
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from './widgets/shared';

const CCAF_SURFACE_BRIDGE_STYLE = {
  '--ccaf-surface-bg': 'var(--a2ui-color-surface, var(--color-surface))',
  '--ccaf-surface-border': 'var(--a2ui-color-border, var(--color-line))',
  '--ccaf-surface-text': 'var(--a2ui-color-on-surface, var(--color-ink))',
  '--ccaf-accent': 'var(--a2ui-color-primary, var(--color-accent))',
  '--ccaf-radius': 'var(--a2ui-border-radius, 0.75rem)',
  color: 'var(--ccaf-surface-text)',
} as CSSProperties;

function CcafSurfaceChrome({
  componentName,
  children,
}: {
  componentName: string;
  children: ReactNode;
}) {
  return (
    <div
      className="ccaf-surface-chrome min-w-0"
      data-ccaf-component={componentName}
      style={CCAF_SURFACE_BRIDGE_STYLE}
    >
      {children}
    </div>
  );
}

function createCcafComponent<T extends ComponentApi>(
  api: T,
  View: (props: { context: ComponentContext }) => ReactNode
): ReactComponentImplementation {
  return createBinderlessComponentImplementation(api, ({ context }) => (
    <CcafSurfaceChrome componentName={api.name}>
      <View context={context} />
    </CcafSurfaceChrome>
  ));
}

const SimulationLabImpl = createCcafComponent(SimulationLabApi, SimulationLabView);

const ConceptCheckImpl = createCcafComponent(ConceptCheckApi, ConceptCheckView);

const ConfigInspectorImpl = createCcafComponent(ConfigInspectorApi, ConfigInspectorView);

const ArchitectureDiagramImpl = createCcafComponent(
  ArchitectureDiagramApi,
  ArchitectureDiagramView
);

const ScenarioWalkthroughImpl = createCcafComponent(
  ScenarioWalkthroughApi,
  ScenarioWalkthroughView
);

const DebriefSummaryImpl = createCcafComponent(DebriefSummaryApi, DebriefSummaryView);

const RequestLabImpl = createCcafComponent(RequestLabApi, RequestLabView);

const WhatIfLabImpl = createCcafComponent(WhatIfLabApi, WhatIfLabView);

export const CCAF_REACT_COMPONENTS: ReactComponentImplementation[] = [
  SimulationLabImpl,
  ConceptCheckImpl,
  ConfigInspectorImpl,
  ArchitectureDiagramImpl,
  ScenarioWalkthroughImpl,
  DebriefSummaryImpl,
  RequestLabImpl,
  WhatIfLabImpl,
];

let cachedReactCatalog: Catalog<ComponentApi, FunctionImplementation> | null = null;

export function getCcafReactCatalog(): Catalog<ComponentApi, FunctionImplementation> {
  if (!cachedReactCatalog) {
    cachedReactCatalog = new Catalog<ComponentApi, FunctionImplementation>(
      CCAF_CATALOG_ID,
      '1.0',
      CCAF_REACT_COMPONENTS,
      []
    );
  }
  return cachedReactCatalog;
}
