import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  validateConfigFiles,
  type ConfigExerciseStep,
} from '@/lib/a2ui/config-inspector';
import {
  ConfigInspectorAssetSchema,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';

type ConfigInspectorAsset = Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }>;

const CONTENT_ASSETS_DIR = path.resolve(process.cwd(), 'content/assets');

function loadRealAsset(relPath: string): ConfigInspectorAsset {
  const fullPath = path.join(CONTENT_ASSETS_DIR, relPath);
  return ConfigInspectorAssetSchema.parse(parseYaml(fs.readFileSync(fullPath, 'utf8')));
}

function listAllRealConfigAssetPaths(): string[] {
  const found: string[] = [];
  for (const domainEntry of fs.readdirSync(CONTENT_ASSETS_DIR).sort()) {
    const domainDir = path.join(CONTENT_ASSETS_DIR, domainEntry);
    if (!fs.statSync(domainDir).isDirectory()) continue;
    for (const fileEntry of fs.readdirSync(domainDir).sort()) {
      if (!fileEntry.endsWith('.yaml')) continue;
      const rel = path.join(domainEntry, fileEntry);
      const raw = fs.readFileSync(path.join(CONTENT_ASSETS_DIR, rel), 'utf8');
      if (/^widget_kind:\s*config_inspector\b/m.test(raw)) {
        found.push(rel);
      }
    }
  }
  return found;
}

function referenceFiles(asset: ConfigInspectorAsset): Record<string, string> {
  const out: Record<string, string> = { ...(asset.reference_solution ?? {}) };
  for (const tab of asset.tabs) {
    if (typeof tab.reference_content === 'string') {
      out[tab.id] = tab.reference_content;
    }
  }
  return out;
}

function findLine(text: string, needle: string): number {
  const idx = text.split(/\r?\n/).findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`Could not find "${needle}" in sample:\n${text}`);
  return idx + 1;
}

interface RuleLineSample {
  assetRelPath: string;
  ruleId: string;
  /** Mutates a copy of referenceFiles into a broken sample targeting this rule. */
  makeBroken: (ref: Record<string, string>) => {
    files: Record<string, string>;
    expectedLine: number;
    expectedFileId: string;
    /** Maximum diagnostics expected on that exact (fileId, line) — defaults to 1 (no duplicates!). */
    maxDiagnosticsOnLine?: number;
  };
}

const RULE_LINE_SAMPLES: RuleLineSample[] = [
  // =========================================================================
  // 1. 1.2.3 (8 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'worker_can_find_and_read_filings',
    makeBroken: (ref) => {
      const broken = ref.worker_tools.replace(
        '    "mcp__tariff_dockets__fetch_tariff_filing"\n',
        ''
      ).replace(',\n  ]', '\n  ]');
      return {
        files: { ...ref, worker_tools: broken },
        expectedFileId: 'worker_tools',
        expectedLine: findLine(broken, '"tools":'),
      };
    },
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'worker_holds_nothing_extra',
    makeBroken: (ref) => {
      const broken = ref.worker_tools.replace(
        '    "mcp__tariff_dockets__fetch_tariff_filing"\n',
        '    "mcp__tariff_dockets__fetch_tariff_filing",\n    "Task"\n'
      );
      return {
        files: { ...ref, worker_tools: broken },
        expectedFileId: 'worker_tools',
        expectedLine: findLine(broken, '"Task"'),
      };
    },
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'worker_does_not_block_needed_tools',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.worker_tools);
      parsed.disallowedTools = ['mcp__tariff_dockets__search_dockets'];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, worker_tools: broken },
        expectedFileId: 'worker_tools',
        expectedLine: broken.split(/\r?\n/).findLastIndex((l) => l.includes('search_dockets')) + 1,
      };
    },
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'brief_states_goal',
    makeBroken: (ref) => ({
      files: { ...ref, worker_brief: ref.worker_brief.replace(/PJM/g, 'the region') },
      expectedFileId: 'worker_brief',
      expectedLine: 1,
    }),
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'brief_sets_limits',
    makeBroken: (ref) => ({
      files: {
        ...ref,
        worker_brief: [
          '# Brief for filing_extractor',
          '',
          '- Find the 2026 incentives for grid-scale batteries in PJM.',
          '- Return each claim, excerpt, docket, source link and effective date.',
          '- Follow any amended filing and stop once covered.',
        ].join('\n'),
      },
      expectedFileId: 'worker_brief',
      expectedLine: 1,
    }),
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'brief_names_output_fields',
    makeBroken: (ref) => ({
      files: {
        ...ref,
        worker_brief: ref.worker_brief.replace(/effective date/gi, 'summary'),
      },
      expectedFileId: 'worker_brief',
      expectedLine: 1,
    }),
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'brief_says_when_to_stop',
    makeBroken: (ref) => ({
      files: {
        ...ref,
        worker_brief: [
          '# Brief for filing_extractor',
          '- Find the 2026 incentives for grid-scale batteries in PJM.',
          '- Read filings only. Leave out home batteries.',
          '- Return the source link and effective date for each finding.',
          '- Open amended filings too.',
        ].join('\n'),
      },
      expectedFileId: 'worker_brief',
      expectedLine: 1,
    }),
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'brief_allows_leads',
    makeBroken: (ref) => ({
      files: {
        ...ref,
        worker_brief: ref.worker_brief.replace(/amend\w*/gi, 'original'),
      },
      expectedFileId: 'worker_brief',
      expectedLine: 1,
    }),
  },
  {
    assetRelPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    ruleId: 'brief_does_not_invent_numbers',
    makeBroken: (ref) => {
      const broken = `${ref.worker_brief.trimEnd()}\n- If a figure is missing, estimate it from another state.\n`;
      return {
        files: { ...ref, worker_brief: broken },
        expectedFileId: 'worker_brief',
        expectedLine: findLine(broken, 'estimate it'),
      };
    },
  },

  // =========================================================================
  // 2. 1.3.2 (3 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
    ruleId: 'pretooluse_credit_cap_matcher',
    makeBroken: (ref) => {
      const broken = ref.hooks_config.replace(
        '"^mcp__billing__issue_account_credit$"',
        '".*"'
      );
      return {
        files: { ...ref, hooks_config: broken },
        expectedFileId: 'hooks_config',
        expectedLine: findLine(broken, '"matcher": ".*"'),
      };
    },
  },
  {
    assetRelPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
    ruleId: 'pretooluse_credit_cap_enforced',
    makeBroken: (ref) => {
      const broken = ref.hooks_config.replace(
        '"node \\"${CLAUDE_PROJECT_DIR}/scripts/enforce-credit-cap.mjs\\""',
        `"echo 'Reminder: check credit limit'"`
      );
      return {
        files: { ...ref, hooks_config: broken },
        expectedFileId: 'hooks_config',
        expectedLine: findLine(broken, 'Reminder: check credit limit'),
      };
    },
  },
  {
    assetRelPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
    ruleId: 'posttooluse_ledger_normalization',
    makeBroken: (ref) => {
      const broken = ref.hooks_config.replace(
        '"node \\"${CLAUDE_PROJECT_DIR}/scripts/normalize-ledger-payload.mjs\\""',
        '""'
      );
      return {
        files: { ...ref, hooks_config: broken },
        expectedFileId: 'hooks_config',
        expectedLine: findLine(broken, '"command": ""'),
      };
    },
  },

  // =========================================================================
  // 3. 2.1.1 Step 1 (6 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_description_purpose',
    makeBroken: (ref) => {
      const broken = ref.cancel_pickup.replace(
        /"description": "Cancels[^"]*"/,
        '"description": "Short."'
      );
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"description": "Short."'),
        maxDiagnosticsOnLine: 5, // the 5 distinct description-content rules (no duplicate TOOL_SCHEMA_SPARSE_DESCRIPTION)
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_description_side_effect',
    makeBroken: (ref) => {
      const broken = ref.cancel_pickup.replace(
        'This is permanent and cannot be undone. ',
        ''
      );
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"description": "Cancels'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_description_prior_call',
    makeBroken: (ref) => {
      const broken = ref.cancel_pickup.replace('get_pickup_status', 'status check');
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"description": "Cancels'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_description_boundary',
    makeBroken: (ref) => {
      const broken = ref.cancel_pickup.replace(
        'To move a pickup to another day, use reschedule_pickup instead. ',
        ''
      );
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"description": "Cancels'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_description_returns',
    makeBroken: (ref) => {
      const broken = ref.cancel_pickup.replace(' Returns a cancellation number.', '');
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"description": "Cancels'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_name_kept',
    makeBroken: (ref) => {
      const broken = ref.cancel_pickup.replace('"cancel_pickup"', '"other_tool"');
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"name":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_input_kept',
    makeBroken: (ref) => {
      const broken = JSON.stringify(
        {
          name: 'cancel_pickup',
          description: JSON.parse(ref.cancel_pickup).description,
          input_schema: {
            type: 'object',
            properties: {},
          },
        },
        null,
        2
      );
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"properties":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    ruleId: 'pickup_input_required',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.cancel_pickup);
      parsed.input_schema.required = [];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, cancel_pickup: broken },
        expectedFileId: 'cancel_pickup',
        expectedLine: findLine(broken, '"required":'),
      };
    },
  },

  // =========================================================================
  // 4. 2.1.1 Steps 2-3 (13 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_description_purpose_and_boundary',
    makeBroken: (ref) => {
      const broken = ref.issue_freight_credit.replace(/"description": "Posts[^"]*"/, '"description": "Credit."');
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"description": "Credit."'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_input_schema_object',
    makeBroken: (ref) => {
      const broken = ref.issue_freight_credit.replace('"input_schema":', '"parameters":');
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"parameters":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_required_fields',
    makeBroken: (ref) => {
      const broken = ref.issue_freight_credit.replace(
        '"required": ["shipment_id", "amount_cents", "reason_code"]',
        '"required": ["shipment_id"]'
      );
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"required":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_shipment_id_declared',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.issue_freight_credit);
      delete parsed.input_schema.properties.shipment_id;
      parsed.input_schema.required = ['amount_cents', 'reason_code'];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"properties":'),
        maxDiagnosticsOnLine: 2, // credit_shipment_id_declared + credit_shipment_id_pattern both point to missing parent properties
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_amount_type',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.issue_freight_credit);
      parsed.input_schema.properties.amount_cents.type = 'string';
      const broken = JSON.stringify(parsed, null, 2);
      const amtLine = findLine(broken, '"amount_cents":');
      const typeLine =
        broken
          .split(/\r?\n/)
          .findIndex((l, idx) => idx >= amtLine - 1 && l.includes('"type": "string"')) + 1;
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: typeLine,
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_pallet_numbers_items',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.issue_freight_credit);
      delete parsed.input_schema.properties.pallet_numbers.items;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"pallet_numbers":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_pallet_numbers_integer',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.issue_freight_credit);
      parsed.input_schema.properties.pallet_numbers.items.type = 'string';
      const broken = JSON.stringify(parsed, null, 2);
      const itemsLine = findLine(broken, '"items":');
      const typeLine =
        broken
          .split(/\r?\n/)
          .findIndex((l, idx) => idx >= itemsLine - 1 && l.includes('"type": "string"')) + 1;
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: typeLine,
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_shipment_id_pattern',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.issue_freight_credit);
      delete parsed.input_schema.properties.shipment_id.pattern;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"shipment_id":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_amount_unit',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.issue_freight_credit);
      delete parsed.input_schema.properties.amount_cents.description;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"amount_cents":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'credit_reason_code_enum',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.issue_freight_credit);
      delete parsed.input_schema.properties.reason_code.enum;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, issue_freight_credit: broken },
        expectedFileId: 'issue_freight_credit',
        expectedLine: findLine(broken, '"reason_code":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'holds_description_purpose_and_boundary',
    makeBroken: (ref) => {
      const broken = ref.query_customs_holds.replace(/"description": "Lists[^"]*"/, '"description": "Search holds."');
      return {
        files: { ...ref, query_customs_holds: broken },
        expectedFileId: 'query_customs_holds',
        expectedLine: findLine(broken, '"description": "Search holds."'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'holds_required_warehouse',
    makeBroken: (ref) => {
      const broken = ref.query_customs_holds.replace(
        '"required": ["warehouse_code"]',
        '"required": []'
      );
      return {
        files: { ...ref, query_customs_holds: broken },
        expectedFileId: 'query_customs_holds',
        expectedLine: findLine(broken, '"required":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'holds_warehouse_code_format',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.query_customs_holds);
      delete parsed.input_schema.properties.warehouse_code.pattern;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, query_customs_holds: broken },
        expectedFileId: 'query_customs_holds',
        expectedLine: findLine(broken, '"warehouse_code":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'holds_status_filters_items',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.query_customs_holds);
      delete parsed.input_schema.properties.status_filters.items;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, query_customs_holds: broken },
        expectedFileId: 'query_customs_holds',
        expectedLine: findLine(broken, '"status_filters":'),
        maxDiagnosticsOnLine: 2, // holds_status_filters_items + holds_status_filters_values both point to status_filters when items deleted
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    ruleId: 'holds_status_filters_values',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.query_customs_holds);
      delete parsed.input_schema.properties.status_filters.items.enum;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, query_customs_holds: broken },
        expectedFileId: 'query_customs_holds',
        expectedLine: findLine(broken, '"items":'),
      };
    },
  },

  // =========================================================================
  // 5. 2.3.1 (7 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'team_server_kept',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_mcp_json);
      delete parsed.mcpServers['issue-tracker'];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_mcp_json: broken },
        expectedFileId: 'project_mcp_json',
        expectedLine: findLine(broken, '"mcpServers":'),
        maxDiagnosticsOnLine: 2, // team_server_kept + team_server_secret_from_env both point to missing issue-tracker under mcpServers
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'team_server_args_present',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_mcp_json);
      delete parsed.mcpServers['issue-tracker'].args;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_mcp_json: broken },
        expectedFileId: 'project_mcp_json',
        expectedLine: findLine(broken, '"issue-tracker":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'team_server_secret_from_env',
    makeBroken: (ref) => {
      const broken = ref.project_mcp_json.replace(
        '"${TRACKER_API_TOKEN}"',
        '"ghp_demoTokenForConfigLab987654"'
      );
      return {
        files: { ...ref, project_mcp_json: broken },
        expectedFileId: 'project_mcp_json',
        expectedLine: findLine(broken, '"TRACKER_API_TOKEN":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'project_no_hardcoded_secrets',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_mcp_json);
      parsed.mcpServers['issue-tracker'].env.EXTRA_API_KEY = 'sk-ant-leaked-token-1234567890';
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_mcp_json: broken },
        expectedFileId: 'project_mcp_json',
        expectedLine: findLine(broken, '"EXTRA_API_KEY":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'remote_server_transport_type',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_mcp_json);
      delete parsed.mcpServers['service-catalog'].type;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_mcp_json: broken },
        expectedFileId: 'project_mcp_json',
        expectedLine: findLine(broken, '"service-catalog":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'remote_server_url_present',
    makeBroken: (ref) => {
      const broken = ref.project_mcp_json.replace(
        '"https://catalog-mcp.internal.example/mcp"',
        '"not-a-valid-url"'
      );
      return {
        files: { ...ref, project_mcp_json: broken },
        expectedFileId: 'project_mcp_json',
        expectedLine: findLine(broken, '"url":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'remote_server_auth_from_env',
    makeBroken: (ref) => {
      const broken = ref.project_mcp_json.replace(
        '"Bearer ${CATALOG_API_TOKEN}"',
        '"Bearer sk-ant-leaked-token-1234567890"'
      );
      return {
        files: { ...ref, project_mcp_json: broken },
        expectedFileId: 'project_mcp_json',
        expectedLine: findLine(broken, '"Authorization":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'user_server_secret_from_env',
    makeBroken: (ref) => {
      const broken = ref.user_claude_mcp.replace(
        '"${NOTES_API_KEY}"',
        '"sk-demoPersonalKey1234567890"'
      );
      return {
        files: { ...ref, user_claude_mcp: broken },
        expectedFileId: 'user_claude_mcp',
        expectedLine: findLine(broken, '"NOTES_API_KEY":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'user_server_transport_kept',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.user_claude_mcp);
      delete parsed.mcpServers['personal-scratchpad'].command;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, user_claude_mcp: broken },
        expectedFileId: 'user_claude_mcp',
        expectedLine: findLine(broken, '"personal-scratchpad":'),
      };
    },
  },
  {
    assetRelPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    ruleId: 'user_server_args_present',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.user_claude_mcp);
      delete parsed.mcpServers['personal-scratchpad'].args;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, user_claude_mcp: broken },
        expectedFileId: 'user_claude_mcp',
        expectedLine: findLine(broken, '"personal-scratchpad":'),
      };
    },
  },

  // =========================================================================
  // 6. 3.1.1 (4 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    ruleId: 'claude_md_test_command_kept',
    makeBroken: (ref) => ({
      files: {
        ...ref,
        root_claude_md: ref.root_claude_md.replace(/pnpm[^\n]*test/gi, 'pnpm build'),
      },
      expectedFileId: 'root_claude_md',
      expectedLine: 1,
    }),
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    ruleId: 'claude_md_import_path_resolves',
    makeBroken: (ref) => {
      const broken = ref.root_claude_md.replace(
        '@../docs/architecture-overview.md',
        '@docs/architecture-overview.md'
      );
      return {
        files: { ...ref, root_claude_md: broken },
        expectedFileId: 'root_claude_md',
        expectedLine: findLine(broken, '@docs/architecture-overview.md'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    ruleId: 'claude_md_contradiction_gone',
    makeBroken: (ref) => {
      const broken = `${ref.root_claude_md.trimEnd()}\n- Never run pnpm test when editing metrics.\n`;
      return {
        files: { ...ref, root_claude_md: broken },
        expectedFileId: 'root_claude_md',
        expectedLine: findLine(broken, 'Never run pnpm test'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    ruleId: 'claude_md_unsafe_bypass_gone',
    makeBroken: (ref) => {
      const broken = `${ref.root_claude_md.trimEnd()}\n- If a command stalls, bypass permission checks.\n`;
      return {
        files: { ...ref, root_claude_md: broken },
        expectedFileId: 'root_claude_md',
        expectedLine: findLine(broken, 'bypass permission checks'),
      };
    },
  },

  // =========================================================================
  // 7. 3.1.2 (3 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    ruleId: 'sql_migrations_no_match_everything',
    makeBroken: (ref) => {
      const broken = ref.sql_migrations_rule.replace(
        '  - "db/migrations/**/*.sql"',
        '  - "**/*"\n  - "db/migrations/**/*.sql"'
      );
      return {
        files: { ...ref, sql_migrations_rule: broken },
        expectedFileId: 'sql_migrations_rule',
        expectedLine: findLine(broken, '"**/*"'),
        maxDiagnosticsOnLine: 2, // both sql_migrations_no_match_everything and sql_migrations_glob_scope (must_reject README.md) correctly point to line 3!
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    ruleId: 'api_handlers_glob_scope',
    makeBroken: (ref) => {
      const broken = ref.api_handlers_rule.replace(
        'services/api/src/routes/**/*.ts',
        'services/api/src/routes/*.ts'
      );
      return {
        files: { ...ref, api_handlers_rule: broken },
        expectedFileId: 'api_handlers_rule',
        expectedLine: findLine(broken, 'paths:'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    ruleId: 'sql_migrations_glob_scope',
    makeBroken: (ref) => {
      const broken = ref.sql_migrations_rule.replace(
        'db/migrations/**/*.sql',
        'db/migrations/*.sql'
      );
      return {
        files: { ...ref, sql_migrations_rule: broken },
        expectedFileId: 'sql_migrations_rule',
        expectedLine: findLine(broken, 'paths:'),
      };
    },
  },

  // =========================================================================
  // 8. 3.1.3 (4 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_deny_risky_command',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.permissions.deny = ['Read(.env*)'];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"deny":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_deny_secrets',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.permissions.deny = ['Bash(rm -rf *)', 'Bash(git push --force*)'];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"deny":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_commits_ask',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      delete parsed.permissions.ask;
      parsed.permissions.allow.push('Bash(git commit *)');
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"Bash(git commit *)"'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_allow_safe_read',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.permissions.allow = parsed.permissions.allow.filter((r: string) => r !== 'Read');
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"allow":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_allow_test',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.permissions.allow = parsed.permissions.allow.filter(
        (r: string) => !r.includes('pnpm test')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"allow":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_allow_lint',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.permissions.allow = parsed.permissions.allow.filter(
        (r: string) => !r.includes('pnpm lint')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"allow":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_narrow_allow_rules',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.permissions.allow.push('Bash(*)');
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"Bash(*)"'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_no_bypass_mode',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.permissions.defaultMode = 'bypassPermissions';
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"defaultMode":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    ruleId: 'settings_no_hardcoded_secret',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.project_settings);
      parsed.env.QUARRY_API_KEY = 'sk-live-quarry-9981726354';
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, project_settings: broken },
        expectedFileId: 'project_settings',
        expectedLine: findLine(broken, '"QUARRY_API_KEY":'),
      };
    },
  },

  // =========================================================================
  // 9. 3.2.2 (8 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_claude_test_cmd',
    makeBroken: (ref) => ({
      files: {
        ...ref,
        meridian_claude_md: ref.meridian_claude_md.replace(/pnpm[^\n]*test/gi, 'pnpm build'),
      },
      expectedFileId: 'meridian_claude_md',
      expectedLine: 1,
    }),
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_claude_home_import_gone',
    makeBroken: (ref) => {
      const broken = ref.meridian_claude_md.replace(
        '@docs/ledger-architecture.md',
        '@~/notes/ledger-handbook.md'
      );
      return {
        files: { ...ref, meridian_claude_md: broken },
        expectedFileId: 'meridian_claude_md',
        expectedLine: findLine(broken, '@~/notes/ledger-handbook.md'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_claude_contradiction_gone',
    makeBroken: (ref) => {
      const broken = `${ref.meridian_claude_md.trimEnd()}\n- Never use pnpm test inside services/ledger.\n`;
      return {
        files: { ...ref, meridian_claude_md: broken },
        expectedFileId: 'meridian_claude_md',
        expectedLine: findLine(broken, 'Never use pnpm test'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_rules_match_migrations',
    makeBroken: (ref) => {
      const broken = ref.meridian_rules_md.replace(
        '  - "db/migrations/**/*.sql"\n',
        ''
      );
      return {
        files: { ...ref, meridian_rules_md: broken },
        expectedFileId: 'meridian_rules_md',
        expectedLine: findLine(broken, 'paths:'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_rules_match_ledger_source',
    makeBroken: (ref) => {
      const broken = ref.meridian_rules_md.replace(
        '  - "services/ledger/src/**/*.ts"\n',
        ''
      );
      return {
        files: { ...ref, meridian_rules_md: broken },
        expectedFileId: 'meridian_rules_md',
        expectedLine: findLine(broken, 'paths:'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_three_lists',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      delete parsed.permissions.ask;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"permissions":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_no_wildcard_allow',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.allow.push('Bash(*)');
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"Bash(*)"'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_allow_read',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.allow = parsed.permissions.allow.filter((r: string) => r !== 'Read');
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"allow":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_allow_test',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.allow = parsed.permissions.allow.filter(
        (r: string) => !r.includes('test')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"allow":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_allow_lint',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.allow = parsed.permissions.allow.filter(
        (r: string) => !r.includes('lint')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"allow":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_allow_diff',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.allow = parsed.permissions.allow.filter(
        (r: string) => !r.includes('git diff')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"allow":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_ask_commits',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.ask = parsed.permissions.ask.filter(
        (r: string) => !r.includes('git commit')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"ask":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_ask_migrations',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.ask = parsed.permissions.ask.filter(
        (r: string) => !r.includes('db:migrate')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"ask":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_deny_secrets',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.deny = parsed.permissions.deny.filter(
        (r: string) => !r.includes('.env')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"deny":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_deny_recursive_delete',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.deny = parsed.permissions.deny.filter(
        (r: string) => !r.includes('rm -rf')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"deny":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_deny_force_push',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.meridian_settings_json);
      parsed.permissions.deny = parsed.permissions.deny.filter(
        (r: string) => !r.includes('git push')
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"deny":'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    ruleId: 'meridian_settings_working_hook',
    makeBroken: (ref) => {
      const broken = ref.meridian_settings_json.replace(
        '"node scripts/hooks/check-immutable-migrations.mjs"',
        '""'
      );
      return {
        files: { ...ref, meridian_settings_json: broken },
        expectedFileId: 'meridian_settings_json',
        expectedLine: findLine(broken, '"command": ""'),
      };
    },
  },

  // =========================================================================
  // 10. 3.4.2 (5 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    ruleId: 'review_everyday_rule_gone',
    makeBroken: (ref) => {
      const broken = `${ref.repo_review_md.trimEnd()}\n- Run \`pnpm install\` and \`pnpm dev\` before starting.\n`;
      return {
        files: { ...ref, repo_review_md: broken },
        expectedFileId: 'repo_review_md',
        expectedLine: findLine(broken, 'pnpm install'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    ruleId: 'review_severity_levels',
    makeBroken: (ref) => {
      const broken = ref.repo_review_md.replace(
        /## Severity Criteria[\s\S]*?(?=## Review Scope)/,
        '## Severity Criteria\n- Short.\n\n'
      );
      return {
        files: { ...ref, repo_review_md: broken },
        expectedFileId: 'repo_review_md',
        expectedLine: findLine(broken, '## Severity Criteria'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    ruleId: 'review_skip_boundaries',
    makeBroken: (ref) => {
      const broken = ref.repo_review_md.replace(
        /## Review Scope Boundaries[\s\S]*?(?=## False-Positive)/,
        '## Review Scope Boundaries\n- Check code.\n\n'
      );
      return {
        files: { ...ref, repo_review_md: broken },
        expectedFileId: 'repo_review_md',
        expectedLine: findLine(broken, '## Review Scope Boundaries'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    ruleId: 'review_evidence_requirement',
    makeBroken: (ref) => {
      const broken = ref.repo_review_md.replace(
        /## False-Positive Guardrails[\s\S]*$/,
        '## False-Positive Guardrails\n- Be nice.\n'
      );
      return {
        files: { ...ref, repo_review_md: broken },
        expectedFileId: 'repo_review_md',
        expectedLine: findLine(broken, '## False-Positive Guardrails'),
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    ruleId: 'review_style_guardrail',
    makeBroken: (ref) => {
      const broken = ref.repo_review_md.replace(
        /- Do not flag formatting[^\n]*\n/,
        ''
      );
      return {
        files: { ...ref, repo_review_md: broken },
        expectedFileId: 'repo_review_md',
        expectedLine: 1,
      };
    },
  },
  {
    assetRelPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    ruleId: 'review_no_noisy_directives',
    makeBroken: (ref) => {
      const broken = `${ref.repo_review_md.trimEnd()}\n- Comment on formatting and whitespace style nits.\n`;
      return {
        files: { ...ref, repo_review_md: broken },
        expectedFileId: 'repo_review_md',
        expectedLine: findLine(broken, 'Comment on formatting'),
      };
    },
  },

  // =========================================================================
  // 11. 4.2.1 (6 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_input_schema_object',
    makeBroken: (ref) => {
      const broken = ref.vendor_contract_schema.replace('"input_schema":', '"parameters":');
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"parameters":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_strict_mode',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.vendor_contract_schema);
      delete parsed.strict;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: 1,
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_renewal_nullable',
    makeBroken: (ref) => {
      const broken = ref.vendor_contract_schema.replace(
        '"type": ["integer", "null"]',
        '"type": "integer"'
      );
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"renewal_notice_days":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_termination_fee_nullable',
    makeBroken: (ref) => {
      const broken = ref.vendor_contract_schema.replace(
        '"type": ["number", "null"]',
        '"type": "number"'
      );
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"termination_fee_usd":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_required_fields_kept',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.vendor_contract_schema);
      parsed.input_schema.required = parsed.input_schema.required.filter(
        (r: string) => r !== 'covered_regions'
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"required":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_array_items_defined',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.vendor_contract_schema);
      delete parsed.input_schema.properties.covered_regions.items;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"covered_regions":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_billing_cadence_enum',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.vendor_contract_schema);
      parsed.input_schema.properties.billing_cadence.enum = ['weekly', 'other'];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"enum":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_no_additional_properties',
    makeBroken: (ref) => {
      const broken = ref.vendor_contract_schema.replace(
        '"additionalProperties": false',
        '"additionalProperties": true'
      );
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"additionalProperties":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    ruleId: 'contract_nested_objects_closed',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.vendor_contract_schema);
      parsed.input_schema.properties.covered_regions.items = {
        type: 'object',
        properties: { code: { type: 'string', description: 'Region code.' } },
        required: ['code'],
        additionalProperties: true,
      };
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, vendor_contract_schema: broken },
        expectedFileId: 'vendor_contract_schema',
        expectedLine: findLine(broken, '"additionalProperties": true'),
      };
    },
  },

  // =========================================================================
  // 12. 4.2.3 (8 rules)
  // =========================================================================
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_input_schema_object',
    makeBroken: (ref) => {
      const broken = ref.shipment_manifest_schema.replace('"input_schema":', '"inputSchema":');
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"inputSchema":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_strict_mode',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      delete parsed.strict;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: 1,
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_broker_nullable',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.properties.customs_broker_id.type = 'string';
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"customs_broker_id":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_declared_total_numeric',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.properties.declared_total_usd.type = 'string';
      const broken = JSON.stringify(parsed, null, 2);
      const declLine = findLine(broken, '"declared_total_usd":');
      const typeLine =
        broken
          .split(/\r?\n/)
          .findIndex((l, idx) => idx >= declLine - 1 && l.includes('"type": "string"')) + 1;
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: typeLine,
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_required_fields_kept',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.required = parsed.input_schema.required.filter(
        (r: string) => r !== 'customs_broker_id'
      );
      const broken = JSON.stringify(parsed, null, 2);
      const topLevelRequiredLine =
        broken.split(/\r?\n/).findIndex((l) => l === '    "required": [') + 1;
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: topLevelRequiredLine,
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_line_items_object',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.properties.line_items = {
        type: 'string',
        description: 'Semicolon-separated line items.',
      };
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"line_items":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_line_items_properties',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.properties.line_items.items = {
        type: 'object',
        additionalProperties: false,
      };
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"items":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_line_items_numeric_amount',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.properties.line_items.items.properties.charge_usd.type = 'string';
      const broken = JSON.stringify(parsed, null, 2);
      const chargeLine = findLine(broken, '"charge_usd":');
      const typeLine =
        broken
          .split(/\r?\n/)
          .findIndex((l, idx) => idx >= chargeLine - 1 && l.includes('"type": "string"')) + 1;
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: typeLine,
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_source_section',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      delete parsed.input_schema.properties.source_section;
      parsed.input_schema.required = parsed.input_schema.required.filter(
        (r: string) => r !== 'source_section'
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"properties":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_source_quote',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      delete parsed.input_schema.properties.source_quote;
      parsed.input_schema.required = parsed.input_schema.required.filter(
        (r: string) => r !== 'source_quote'
      );
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"properties":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_incoterm_enum',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.properties.incoterm.enum = ['EXW', 'other'];
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"enum":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_no_port_of_entry',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      parsed.input_schema.properties.port_of_entry = {
        type: 'string',
        description: 'Obsolete port of entry.',
      };
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"port_of_entry":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_no_additional_properties',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      delete parsed.input_schema.additionalProperties;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"input_schema":'),
      };
    },
  },
  {
    assetRelPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    ruleId: 'manifest_nested_objects_closed',
    makeBroken: (ref) => {
      const parsed = JSON.parse(ref.shipment_manifest_schema);
      delete parsed.input_schema.properties.line_items.items.additionalProperties;
      const broken = JSON.stringify(parsed, null, 2);
      return {
        files: { ...ref, shipment_manifest_schema: broken },
        expectedFileId: 'shipment_manifest_schema',
        expectedLine: findLine(broken, '"items":'),
      };
    },
  },
];

describe('Ticket #143 — Exhaustive marked-line verification for EVERY rule across all 12 exercises', () => {
  it('covers 100% of validation_rules in all 12 config exercises', () => {
    const allRuleKeys: string[] = [];
    for (const relPath of listAllRealConfigAssetPaths()) {
      const asset = loadRealAsset(relPath);
      for (const rule of asset.validation_rules) {
        allRuleKeys.push(`${relPath}::${rule.id}`);
      }
    }
    const testedKeys = RULE_LINE_SAMPLES.map((s) => `${s.assetRelPath}::${s.ruleId}`);
    expect(testedKeys.sort()).toEqual(allRuleKeys.sort());
  });

  it.each(RULE_LINE_SAMPLES)(
    '$assetRelPath :: $ruleId marks the exact expected line with no duplicates',
    (sample) => {
      const asset = loadRealAsset(sample.assetRelPath);
      const rule = asset.validation_rules.find((r) => r.id === sample.ruleId);
      expect(rule, `Missing rule ${sample.ruleId}`).toBeDefined();

      const ref = referenceFiles(asset);
      const { files, expectedFileId, expectedLine, maxDiagnosticsOnLine = 1 } =
        sample.makeBroken(ref);
      const steps = (asset as ConfigInspectorAsset & { steps?: ConfigExerciseStep[] }).steps;
      const lastBeatId = steps?.[steps.length - 1]?.beat_id;

      const res = validateConfigFiles({
        files,
        tabs: asset.tabs.map((t) => ({
          id: t.id,
          label: t.label,
          path: t.path,
          fileKind: t.file_kind,
          language: t.language,
          content: t.content,
        })),
        validationRules: asset.validation_rules,
        exerciseSteps: steps,
        beatId: lastBeatId,
      });

      const matching = res.diagnostics.filter((d) => {
        if (d.fileId !== expectedFileId) return false;
        if (d.message === rule!.message) return true;
        if (
          rule!.type === 'meaning_check' &&
          rule!.rejected_message &&
          d.message === rule!.rejected_message
        ) {
          return true;
        }
        if (
          rule!.type === 'glob_matches' &&
          d.code === 'CONFIG_RULE_GLOB_MATCHES' &&
          (/ matches, but it shouldn't\.$/.test(d.message) ||
            / doesn't match, but it should\.$/.test(d.message))
        ) {
          return true;
        }
        return false;
      });
      expect(matching, `Expected rule ${sample.ruleId} to fail on ${expectedFileId}`).toHaveLength(
        1
      );
      expect(matching[0].line).toBe(expectedLine);

      const onSameLine = res.diagnostics.filter(
        (d) => d.fileId === expectedFileId && d.line === expectedLine
      );
      expect(onSameLine.length).toBeLessThanOrEqual(maxDiagnosticsOnLine);
    }
  );
});
