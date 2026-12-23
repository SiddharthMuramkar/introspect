'use client';

import {
  createBinderlessComponentImplementation,
  type ReactComponentImplementation,
} from '@a2ui/react';
import {
  Catalog,
  type ComponentApi,
  type FunctionImplementation,
} from '@a2ui/web_core/v1_0';
import {
  ArchitectureDiagramApi,
  CCAF_CATALOG_ID,
  ConceptCheckApi,
  ConfigInspectorApi,
  DebriefSummaryApi,
  ScenarioWalkthroughApi,
  SimulationLabApi,
} from '@/lib/a2ui/ccaf-catalog-shared';
import { ArchitectureDiagramView } from './widgets/ArchitectureDiagram';
import { ConceptCheckView } from './widgets/ConceptCheck';
import { ConfigInspectorView } from './widgets/ConfigInspector';
import { ScenarioWalkthroughView } from './widgets/ScenarioWalkthrough';
import { SimulationLabView } from './widgets/SimulationLab';

export {
  useWidgetCallbacks,
  WidgetCallbacksContext,
  type WidgetCallbacksValue,
} from './widgets/shared';

const SimulationLabImpl = createBinderlessComponentImplementation(
  SimulationLabApi,
  ({ context }) => <SimulationLabView context={context} />
);

const ConceptCheckImpl = createBinderlessComponentImplementation(
  ConceptCheckApi,
  ({ context }) => <ConceptCheckView context={context} />
);

const ConfigInspectorImpl = createBinderlessComponentImplementation(
  ConfigInspectorApi,
  ({ context }) => <ConfigInspectorView context={context} />
);

const ArchitectureDiagramImpl = createBinderlessComponentImplementation(
  ArchitectureDiagramApi,
  ({ context }) => <ArchitectureDiagramView context={context} />
);

const ScenarioWalkthroughImpl = createBinderlessComponentImplementation(
  ScenarioWalkthroughApi,
  ({ context }) => <ScenarioWalkthroughView context={context} />
);

const DebriefSummaryImpl = createBinderlessComponentImplementation(
  DebriefSummaryApi,
  ({ context }) => {
    const title = String(context.componentModel.properties.title ?? 'Debrief Summary');
    return (
      <div className="panel p-5 text-ui">
        <p className="font-medium text-ink">{title}</p>
      </div>
    );
  }
);

export const CCAF_REACT_COMPONENTS: ReactComponentImplementation[] = [
  SimulationLabImpl,
  ConceptCheckImpl,
  ConfigInspectorImpl,
  ArchitectureDiagramImpl,
  ScenarioWalkthroughImpl,
  DebriefSummaryImpl,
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
