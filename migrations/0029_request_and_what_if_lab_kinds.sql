-- Issue #138: two new Interactive Widget kinds, Request Lab and What-if Lab, each with one RPC.
-- NOT VALID skips the scan of existing rows. They already fit the narrower lists.
SET LOCAL lock_timeout = '500ms';

ALTER TABLE lesson_assets DROP CONSTRAINT lesson_assets_widget_kind_check;
ALTER TABLE lesson_assets ADD CONSTRAINT lesson_assets_widget_kind_check CHECK (
  widget_kind IN (
    'config_inspector',
    'architecture_diagram',
    'simulation_lab',
    'scenario_walkthrough',
    'concept_check',
    'request_lab',
    'what_if_lab'
  )
) NOT VALID;

ALTER TABLE surfaces DROP CONSTRAINT surfaces_widget_kind_check;
ALTER TABLE surfaces ADD CONSTRAINT surfaces_widget_kind_check CHECK (
  widget_kind IN (
    'config_inspector',
    'architecture_diagram',
    'simulation_lab',
    'scenario_walkthrough',
    'concept_check',
    'debrief_summary',
    'request_lab',
    'what_if_lab'
  )
) NOT VALID;

ALTER TABLE submissions DROP CONSTRAINT submissions_fn_check;
ALTER TABLE submissions ADD CONSTRAINT submissions_fn_check CHECK (
  fn IN (
    'validateConfig',
    'stepSimulation',
    'commitScenarioStage',
    'checkConceptAnswer',
    'runRequestLab',
    'runWhatIfLab'
  )
) NOT VALID;
