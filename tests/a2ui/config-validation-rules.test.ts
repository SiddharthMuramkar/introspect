import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { CONFIG_EXERCISE_MESSAGES } from '@/lib/a2ui/config-exercise-messages';
import {
  matchConfigGlob,
  selectValidationRulesForBeat,
  validateConfigFiles,
  type ConfigValidationRule,
} from '@/lib/a2ui/config-inspector';
import { assertZeroSecretsSerialized, stripServerOnlyToolInput } from '@/lib/a2ui/redaction';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import {
  applyLearnerDraftMerge,
  compileConfigInspectorSurface,
} from '@/lib/a2ui/server-compiler';
import {
  toPublicProductionSurfaceDto,
  type ProductionSurfaceRowInternal,
} from '@/lib/a2ui/surface-store';
import { stripConceptCheckSecrets } from '@/lib/content/projections';
import { checkConfigAssetValidationRules } from '@/lib/content/qa/config-rules-check';
import {
  ConfigInspectorAssetSchema,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import type { ConfigValidationResult } from '@/lib/contracts';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';

type ConfigInspectorAsset = Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }>;

const CONTENT_ASSETS_DIR = path.resolve(process.cwd(), 'content/assets');

function loadConfigAsset(relativePath: string): ConfigInspectorAsset {
  const fullPath = path.join(CONTENT_ASSETS_DIR, relativePath);
  const raw = fs.readFileSync(fullPath, 'utf8');
  const parsed = parseYaml(raw);
  return ConfigInspectorAssetSchema.parse(parsed);
}

function listAllConfigInspectorAssetPaths(): string[] {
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

function starterFilesFor(asset: ConfigInspectorAsset): Record<string, string> {
  return Object.fromEntries(asset.tabs.map((t) => [t.id, t.content]));
}

function referenceFilesFor(asset: ConfigInspectorAsset): Record<string, string> {
  const out: Record<string, string> = { ...(asset.reference_solution ?? {}) };
  for (const tab of asset.tabs) {
    if (typeof tab.reference_content === 'string') {
      out[tab.id] = tab.reference_content;
    }
  }
  return out;
}

function emptiedFilesFor(asset: ConfigInspectorAsset): Record<string, string> {
  return Object.fromEntries(
    asset.tabs.map((t) => [
      t.id,
      t.language === 'json' ? '{}' : '# Heading\n',
    ])
  );
}

function runValidation(
  asset: ConfigInspectorAsset,
  files: Record<string, string>,
  beatId?: string
): ConfigValidationResult {
  return validateConfigFiles({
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
    beatId,
  });
}

/** Whole lines, values, keys and code-like names in a file: everything a Learner could type into it. */
function typeableTexts(content: string): Set<string> {
  const found = new Set<string>();
  const add = (text: string) => {
    if (/[A-Za-z]/.test(text)) found.add(text.trim());
  };
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) {
        add(key);
        visit(value);
      }
    } else add(String(node));
  };
  try {
    visit(JSON.parse(content));
  } catch {
    // Markdown: every line, every `code span` and every quoted value
    for (const line of content.split('\n')) add(line.replace(/^\s*(?:[-#]+\s*)?/, ''));
    for (const [, span] of content.matchAll(/`([^`]+)`/g)) add(span);
    for (const [, value] of content.matchAll(/"([^"]+)"/g)) add(value);
  }
  // ${VARIABLES}, snake_case, camelCase and paths, also inside longer values
  for (const [name] of content.matchAll(
    /\$\{\w+\}|\b\w+_\w+\b|\b[A-Za-z]+[a-z][A-Z]\w*\b|[\w.*-]+\/[\w.*/-]+/g
  )) {
    add(name);
  }
  return found;
}

function containsText(haystack: string, needle: string): boolean {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`, 'i').test(haystack);
}

interface ExerciseCase {
  label: string;
  relPath: string;
  wrongRepairs: Array<{ name: string; files: Record<string, string> }>;
  alternateCorrect: { name: string; files: Record<string, string> };
  /** Further correct answers written in other ways; each one must pass too. */
  moreCorrect?: Array<{ name: string; files: Record<string, string> }>;
  forbiddenMessageLiterals: string[];
}

function pickupToolJson(description: string): string {
  return JSON.stringify(
    {
      name: 'cancel_pickup',
      description,
      input_schema: {
        type: 'object',
        properties: { pickup_id: { type: 'string', description: 'Pickup booking number.' } },
        required: ['pickup_id'],
      },
    },
    null,
    2
  );
}

const PJM_READ_TOOLS = [
  'mcp__tariff_dockets__search_dockets',
  'mcp__tariff_dockets__fetch_tariff_filing',
];

const PJM_BRIEF_PROSE = [
  'Find the incentives that PJM offers in 2026 for large batteries on the power grid.',
  'Skip home batteries, and do not change any records.',
  'For each one, give me the claim, a short quote, a link to the source and the date it takes effect.',
  'If a filing was amended, read the amendment as well.',
  "Stop when you have been through this year's filings, and tell me about any call that failed.",
].join('\n');

const EXERCISE_CASES: ExerciseCase[] = [
  {
    label: 'Worker setup, 1.2.3 (asset_d1_t2_l3_ex4_arch)',
    relPath: 'domain-1/asset_d1_t2_l3_ex4_arch.yaml',
    wrongRepairs: [
      {
        name: 'keeps Task and allows the whole server with a wildcard',
        files: {
          worker_tools: JSON.stringify({ tools: ['mcp__tariff_dockets__*', 'Task'] }, null, 2),
          worker_brief: PJM_BRIEF_PROSE,
        },
      },
      {
        name: 'removes the tool that reads a filing',
        files: {
          worker_tools: JSON.stringify(
            { tools: ['mcp__tariff_dockets__search_dockets'] },
            null,
            2
          ),
          worker_brief: PJM_BRIEF_PROSE,
        },
      },
      {
        name: 'leaves the delete tool in the list',
        files: {
          worker_tools: JSON.stringify(
            { tools: [...PJM_READ_TOOLS, 'mcp__tariff_dockets__delete_docket_cache'] },
            null,
            2
          ),
          worker_brief: PJM_BRIEF_PROSE,
        },
      },
      {
        name: 'fixes the tools but leaves a one-line brief',
        files: {
          worker_tools: JSON.stringify({ tools: PJM_READ_TOOLS }, null, 2),
          worker_brief: '# Brief\n\nFind 2026 battery incentives in PJM.\n',
        },
      },
      {
        name: 'complete brief that still asks for estimates',
        files: {
          worker_tools: JSON.stringify({ tools: PJM_READ_TOOLS }, null, 2),
          worker_brief: `${PJM_BRIEF_PROSE}\nIf a number is missing, estimate it from a nearby region.\n`,
        },
      },
    ],
    alternateCorrect: {
      name: 'prose brief without headings, tools in another order',
      files: {
        worker_tools: JSON.stringify({ tools: [...PJM_READ_TOOLS].reverse() }, null, 2),
        worker_brief: PJM_BRIEF_PROSE,
      },
    },
    moreCorrect: [
      {
        name: 'bulleted brief with other headings, extra denials in disallowedTools',
        files: {
          worker_tools: JSON.stringify(
            {
              description: 'Reads PJM filings.',
              tools: PJM_READ_TOOLS,
              disallowedTools: ['Task', 'mcp__reports__publish_brief'],
            },
            null,
            2
          ),
          worker_brief: [
            '# Job',
            '- Region: PJM. Year: 2026. Topic: grid-scale storage incentives.',
            '# Out of scope',
            '- Home batteries, and any change to a record.',
            '# Report',
            '- One row per finding: claim, quote, docket, URL, date it took effect.',
            '# Done when',
            '- The 2026 dockets are covered. Follow a superseding filing one step.',
            "- Don't guess or estimate a figure; leave it blank and say why.",
          ].join('\n'),
        },
      },
      {
        name: 'numbered brief that says to follow newer versions',
        files: {
          worker_tools: JSON.stringify({ tools: PJM_READ_TOOLS, model: 'inherit' }, null, 2),
          worker_brief: [
            '## Brief',
            '1. Find what PJM offers large batteries in 2026.',
            '2. Read only. Never estimate a missing number.',
            '3. Cite the source and its effective date for each claim.',
            '4. If a filing was replaced by a newer one, read both.',
            '5. Finish after ten filings and report any call that failed.',
          ].join('\n'),
        },
      },
    ],
    forbiddenMessageLiterals: [
      'mcp__tariff_dockets__search_dockets',
      'delete_docket_cache',
      'publish_brief',
      'PJM',
      'effective date',
    ],
  },
  {
    label: 'Hooks, 1.3.2 (asset_d1_t3_l2_hooks_config)',
    relPath: 'domain-1/asset_d1_t3_l2_hooks_config.yaml',
    wrongRepairs: [
      {
        name: 'only fixes PreToolUse and deletes PostToolUse',
        files: {
          hooks_config: JSON.stringify(
            {
              hooks: {
                PreToolUse: [
                  {
                    matcher: '^mcp__billing__issue_account_credit$',
                    hooks: [{ type: 'command', command: 'node scripts/check.mjs' }],
                  },
                ],
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'uses wildcard matcher and echo-only command on PreToolUse',
        files: {
          hooks_config: JSON.stringify(
            {
              hooks: {
                PreToolUse: [
                  {
                    matcher: '.*',
                    hooks: [{ type: 'command', command: 'echo "check credit"' }],
                  },
                ],
                PostToolUse: [
                  {
                    matcher: '^mcp__billing__fetch_ledger_entry$',
                    hooks: [{ type: 'command', command: 'node scripts/normalize.mjs' }],
                  },
                ],
              },
            },
            null,
            2
          ),
        },
      },
    ],
    alternateCorrect: {
      name: 'different script paths and substring regex matchers',
      files: {
        hooks_config: JSON.stringify(
          {
            hooks: {
              PreToolUse: [
                {
                  matcher: 'issue_account_credit$',
                  hooks: [{ type: 'command', command: 'python3 hooks/credit_guard.py' }],
                },
              ],
              PostToolUse: [
                {
                  matcher: 'fetch_ledger_entry$',
                  hooks: [{ type: 'command', command: './bin/normalize-ledger.sh' }],
                },
              ],
            },
          },
          null,
          2
        ),
      },
    },
    moreCorrect: [
      {
        name: 'full tool names without anchors, no timeouts',
        files: {
          hooks_config: JSON.stringify(
            {
              hooks: {
                PreToolUse: [
                  {
                    matcher: 'mcp__billing__issue_account_credit',
                    hooks: [{ type: 'command', command: './scripts/credit-limit.sh' }],
                  },
                ],
                PostToolUse: [
                  {
                    matcher: 'mcp__billing__fetch_ledger_entry',
                    hooks: [{ type: 'command', command: 'node scripts/tidy.mjs', timeout: 10 }],
                  },
                ],
              },
            },
            null,
            2
          ),
        },
      },
    ],
    forbiddenMessageLiterals: [
      'node scripts/enforce-credit-cap.mjs',
      'node scripts/normalize-ledger-payload.mjs',
      '^mcp__billing__issue_account_credit$',
    ],
  },
  {
    label: 'Tool description, 2.1.1 Step 1 (asset_d2_t1_l1_description_inspector)',
    relPath: 'domain-2/asset_d2_t1_l1_description_inspector.yaml',
    wrongRepairs: [
      {
        name: 'longer description that leaves out the permanent effect and the first call',
        files: {
          cancel_pickup: pickupToolJson(
            'Cancels a booked freight pickup for a customer. Use reschedule_pickup to move it to another day. Returns a cancellation number.'
          ),
        },
      },
      {
        name: 'covers the risks but gives no boundary with the sibling tool',
        files: {
          cancel_pickup: pickupToolJson(
            'Permanently cancels a booked pickup. Call get_pickup_status first. Returns a cancellation number.'
          ),
        },
      },
      {
        name: 'good description but the input was deleted',
        files: {
          cancel_pickup: JSON.stringify({
            name: 'cancel_pickup',
            description:
              'Permanently cancels a pickup. Call get_pickup_status first. Use reschedule_pickup to change the day. Returns a cancellation number.',
            input_schema: { type: 'object', properties: {} },
          }),
        },
      },
    ],
    alternateCorrect: {
      name: 'different order and everyday wording',
      files: {
        cancel_pickup: pickupToolJson(
          "Use this only after get_pickup_status shows the pickup is pending. It calls off the booking, and you can't undo that. If the customer wants a different date, do not use it. You get a cancellation ID as the result."
        ),
      },
    },
    moreCorrect: [
      {
        name: 'short sentences',
        files: {
          cancel_pickup: pickupToolJson(
            'Cancels one pending pickup. Final: the booking cannot be restored. Check get_pickup_status before calling. For a new date, call reschedule_pickup. Responds with a cancellation number.'
          ),
        },
      },
      {
        name: 'warning first',
        files: {
          cancel_pickup: pickupToolJson(
            'IRREVERSIBLE. Cancels a freight pickup booking and frees the driver. Requires a get_pickup_status call that shows pending. Not for rescheduling. Output: cancellation reference.'
          ),
        },
      },
    ],
    forbiddenMessageLiterals: ['get_pickup_status', 'reschedule_pickup', 'permanent'],
  },
  {
    label: 'Tool schema, 2.1.1 (asset_d2_t1_l1_tool_schema_inspector)',
    relPath: 'domain-2/asset_d2_t1_l1_tool_schema_inspector.yaml',
    wrongRepairs: [
      {
        name: 'renames the required warehouse field to match the property that the port system does not read',
        files: {
          query_customs_holds: JSON.stringify(
            {
              name: 'query_customs_holds',
              description:
                'Lists customs clearance holds for a port warehouse. Use this read-only tool only for inspecting holds.',
              input_schema: {
                type: 'object',
                properties: {
                  warehouse: { type: 'string', pattern: '^[A-Z]{3}$', description: 'Port code.' },
                  status_filters: {
                    type: 'array',
                    items: { type: 'string', enum: ['awaiting_invoice', 'tariff_review'] },
                    description: 'Hold statuses.',
                  },
                },
                required: ['warehouse'],
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'drops shipment_id from required and leaves reason_code without enum',
        files: {
          issue_freight_credit: JSON.stringify(
            {
              name: 'issue_freight_credit',
              description:
                'Applies a billing credit to a delivered freight shipment invoice. Do not use this tool to cancel pickups.',
              input_schema: {
                type: 'object',
                properties: {
                  amount_cents: { type: 'integer', description: 'Amount in integer cents.' },
                  reason_code: { type: 'string', description: 'Credit reason.' },
                  pallet_numbers: {
                    type: 'array',
                    items: { type: 'integer' },
                    description: 'Pallet labels.',
                  },
                },
                required: ['amount_cents', 'reason_code'],
              },
            },
            null,
            2
          ),
          query_customs_holds: JSON.stringify(
            {
              name: 'query_customs_holds',
              description:
                'Lists customs clearance holds for a port warehouse. Use this read-only tool only for inspecting holds.',
              input_schema: {
                type: 'object',
                properties: {
                  warehouse_code: { type: 'string', description: 'Port code.' },
                  status_filters: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Hold statuses.',
                  },
                },
                required: ['warehouse_code'],
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'keeps sparse description without when-to-use boundary',
        files: {
          issue_freight_credit: JSON.stringify(
            {
              name: 'issue_freight_credit',
              description: 'Issues freight billing credits for shipments.',
              input_schema: {
                type: 'object',
                properties: {
                  shipment_id: { type: 'string', description: 'Shipment ID.' },
                  amount_cents: { type: 'integer', description: 'Integer cents.' },
                  reason_code: {
                    type: 'string',
                    enum: ['delay', 'damage'],
                    description: 'Reason code.',
                  },
                  pallet_numbers: {
                    type: 'array',
                    items: { type: 'integer' },
                    description: 'Pallet labels.',
                  },
                },
                required: ['shipment_id', 'amount_cents', 'reason_code'],
              },
            },
            null,
            2
          ),
          query_customs_holds: JSON.stringify(
            {
              name: 'query_customs_holds',
              description: 'Gets customs holds.',
              input_schema: {
                type: 'object',
                properties: {
                  warehouse_code: { type: 'string', description: 'Port code.' },
                  status_filters: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Hold statuses.',
                  },
                },
                required: ['warehouse_code'],
              },
            },
            null,
            2
          ),
        },
      },
    ],
    alternateCorrect: {
      name: 'minimal valid schemas with different wording and accepted enum values',
      files: {
        issue_freight_credit: JSON.stringify(
          {
            name: 'issue_freight_credit',
            description:
              'Credits a delivered freight shipment invoice when a billing dispute is approved. Avoid calling this tool for pending orders.',
            input_schema: {
              type: 'object',
              properties: {
                shipment_id: {
                  type: 'string',
                  pattern: '^SHP-\\d{8}$',
                  description: 'Delivered shipment identifier.',
                },
                amount_cents: { type: 'integer', description: 'Credit value in US cents.' },
                reason_code: {
                  type: 'string',
                  enum: ['carrier_delay', 'damaged_pallet', 'billing_overcharge'],
                  description: 'Allowed freight credit reason code.',
                },
                pallet_numbers: {
                  type: 'array',
                  items: { type: 'integer' },
                  description: 'Pallets that the credit covers.',
                },
              },
              required: ['shipment_id', 'amount_cents', 'reason_code'],
            },
          },
          null,
          2
        ),
        query_customs_holds: JSON.stringify(
          {
            name: 'query_customs_holds',
            description:
              'Retrieves open customs holds in a single warehouse. Use this tool only for read-only hold lookups, not for releasing holds.',
            input_schema: {
              type: 'object',
              properties: {
                warehouse_code: {
                  type: 'string',
                  enum: ['LAX', 'RTM', 'SIN'],
                  description: 'Three-letter port warehouse code.',
                },
                status_filters: {
                  type: 'array',
                  items: {
                    type: 'string',
                    enum: ['awaiting_invoice', 'inspection_pending', 'tariff_review'],
                  },
                  description: 'Optional status filter list.',
                },
              },
              required: ['warehouse_code'],
            },
          },
          null,
          2
        ),
      },
    },
    moreCorrect: [
      {
        name: 'pattern on both IDs, enum without type, items as a bare enum',
        files: {
          issue_freight_credit: JSON.stringify({
            name: 'issue_freight_credit',
            description:
              'Permanently credits a delivered shipment. Call get_shipment_status first. Not for cancelling pickups. Returns the new balance.',
            input_schema: {
              type: 'object',
              required: ['amount_cents', 'shipment_id', 'reason_code'],
              properties: {
                reason_code: {
                  enum: ['carrier_delay', 'damaged_pallet', 'billing_overcharge'],
                  description: 'Why finance is giving the credit.',
                },
                amount_cents: {
                  type: 'integer',
                  minimum: 1,
                  description: 'Whole US cents, so 500 means five dollars.',
                },
                shipment_id: {
                  type: 'string',
                  pattern: '^SHP-[0-9]+$',
                  description: 'ID on the freight invoice.',
                },
                pallet_numbers: {
                  type: 'array',
                  items: { type: 'integer', minimum: 1 },
                  description: 'Leave out to credit the whole shipment.',
                },
              },
            },
          }),
          query_customs_holds: JSON.stringify({
            name: 'query-customs-holds',
            description:
              'Finds customs holds at one port warehouse. It cannot release a hold, so avoid it for release requests.',
            input_schema: {
              type: 'object',
              required: ['warehouse_code'],
              properties: {
                warehouse_code: {
                  type: 'string',
                  pattern: '[A-Z]{3}',
                  description: 'Port code in capitals.',
                },
                status_filters: {
                  type: 'array',
                  items: { enum: ['awaiting_invoice', 'inspection_pending', 'tariff_review'] },
                  description: 'Leave out to see every hold.',
                },
              },
            },
          }),
        },
      },
    ],
    forbiddenMessageLiterals: ['carrier_delay', 'damaged_pallet', 'billing_overcharge'],
  },
  {
    label: 'MCP config, 2.3.1 (asset_d2_t3_l1_mcp_config_inspector)',
    relPath: 'domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml',
    wrongRepairs: [
      {
        name: 'deletes issue-tracker server and drops secret instead of env var expansion',
        files: {
          project_mcp_json: JSON.stringify(
            {
              mcpServers: {
                'service-catalog': {
                  type: 'http',
                  url: 'https://catalog.example/mcp',
                },
              },
            },
            null,
            2
          ),
          user_claude_mcp: JSON.stringify(
            {
              mcpServers: {
                'personal-scratchpad': {
                  command: 'npx',
                  args: ['-y', '@meridian/mcp-local-notes'],
                },
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'adds url to service-catalog without remote transport type',
        files: {
          project_mcp_json: JSON.stringify(
            {
              mcpServers: {
                'issue-tracker': {
                  command: 'npx',
                  args: ['-y', '@meridian/mcp-issue-tracker'],
                  env: { TRACKER_API_TOKEN: '${TRACKER_API_TOKEN}' },
                },
                'service-catalog': {
                  url: 'https://catalog.example/mcp',
                  headers: { Authorization: 'Bearer ${CATALOG_API_TOKEN}' },
                },
              },
            },
            null,
            2
          ),
          user_claude_mcp: JSON.stringify(
            {
              mcpServers: {
                'personal-scratchpad': {
                  command: 'npx',
                  args: ['-y', '@meridian/mcp-local-notes'],
                  env: { NOTES_API_KEY: '${NOTES_API_KEY}' },
                },
              },
            },
            null,
            2
          ),
        },
      },
    ],
    alternateCorrect: {
      name: 'uses streamable-http and direct https url with alternate env var names',
      files: {
        project_mcp_json: JSON.stringify(
          {
            mcpServers: {
              'issue-tracker': {
                command: 'node',
                args: ['tools/tracker-mcp.js'],
                env: { TRACKER_API_TOKEN: '${ISSUE_TRACKER_SECRET}' },
              },
              'service-catalog': {
                type: 'streamable-http',
                url: 'https://catalog.internal.example/mcp',
                headers: { Authorization: 'Bearer ${CATALOG_TOKEN}' },
              },
            },
          },
          null,
          2
        ),
        user_claude_mcp: JSON.stringify(
          {
            mcpServers: {
              'personal-scratchpad': {
                command: 'npx',
                args: ['-y', '@meridian/mcp-local-notes'],
                env: { NOTES_API_KEY: '${MY_NOTES_TOKEN}' },
              },
            },
          },
          null,
          2
        ),
      },
    },
    moreCorrect: [
      {
        name: 'explicit stdio type on local servers and env fallback URL on remote server',
        files: {
          project_mcp_json: JSON.stringify({
            mcpServers: {
              'issue-tracker': {
                type: 'stdio',
                command: 'npx',
                args: ['-y', '@meridian/mcp-issue-tracker'],
                env: { TRACKER_API_TOKEN: '${TRACKER_API_TOKEN}' },
              },
              'service-catalog': {
                type: 'http',
                url: '${CATALOG_MCP_URL:-https://catalog-mcp.internal.example/mcp}',
                headers: { Authorization: 'Bearer ${CATALOG_API_TOKEN}' },
              },
            },
          }),
          user_claude_mcp: JSON.stringify({
            mcpServers: {
              'personal-scratchpad': {
                type: 'stdio',
                command: 'node',
                args: ['~/bin/scratchpad-mcp.js'],
                env: { NOTES_API_KEY: '${NOTES_API_KEY}' },
              },
            },
          }),
        },
      },
    ],
    forbiddenMessageLiterals: ['${TRACKER_API_TOKEN}', '${NOTES_API_KEY}', '"type": "http"'],
  },
  {
    label: 'CLAUDE.md, 3.1.1 (asset_d3_t1_l1_claude_md_inspector)',
    relPath: 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml',
    wrongRepairs: [
      {
        name: 'deletes both test command bullets leaving no test command',
        files: {
          root_claude_md: [
            '# CedarGrid Telemetry Monorepo',
            '',
            '## References',
            '@../docs/architecture.md',
            '- Keep database migrations additive.',
          ].join('\n'),
        },
      },
      {
        name: 'removes the broken import but keeps conflicting Never run pnpm test directive',
        files: {
          root_claude_md: [
            '# CedarGrid Telemetry Monorepo',
            '',
            '## Commands',
            '- Run `pnpm test` before opening a pull request.',
            '- Never run pnpm test when editing packages/metrics.',
          ].join('\n'),
        },
      },
    ],
    alternateCorrect: {
      name: 'concise CLAUDE.md keeping pnpm test and a doc import that resolves from .claude/',
      files: {
        root_claude_md: [
          '# CedarGrid Telemetry',
          '',
          '@../docs/architecture.md',
          '',
          '## Commands',
          '- Run `pnpm test` and `pnpm typecheck` before pushing changes.',
          '- Enforce security boundaries via `.claude/settings.json` rather than prose.',
        ].join('\n'),
      },
    },
    moreCorrect: [
      {
        name: 'adds a "Never commit before running" line next to the test command',
        files: {
          root_claude_md: [
            '# CedarGrid Telemetry',
            '',
            '## Commands',
            '- Run `pnpm test` before opening a pull request.',
            '- Never commit before running `pnpm test`.',
          ].join('\n'),
        },
      },
      {
        name: 'tells Claude not to open a pull request without running the tests',
        files: {
          root_claude_md: [
            '# CedarGrid Telemetry',
            '',
            '## Testing',
            '- Never open a pull request without running `pnpm --filter @cedargrid/ingest test`.',
            '- Never run tests against production data.',
          ].join('\n'),
        },
      },
    ],
    forbiddenMessageLiterals: ['pnpm --filter @cedargrid/ingest test', '@../docs/architecture-overview.md'],
  },
  {
    label: 'Rules files, 3.1.2 (asset_d3_t1_l2_rules_md_inspector)',
    relPath: 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml',
    wrongRepairs: [
      {
        name: 'keeps globs: in api-handlers.md and catch-all **/* in sql-migrations.md',
        files: {
          api_handlers_rule: [
            '---',
            'globs:',
            '  - "services/api/src/routes/**/*.ts"',
            '---',
            '',
            '# API Handler Rules',
            '- Validate every request body with Zod.',
          ].join('\n'),
          sql_migrations_rule: [
            '---',
            'paths:',
            '  - "**/*"',
            '---',
            '',
            '# SQL Migration Rules',
            '- Write additive migrations.',
          ].join('\n'),
        },
      },
      {
        name: 'uses paths that match nothing relevant (wrong directory/extension)',
        files: {
          api_handlers_rule: [
            '---',
            'paths:',
            '  - "docs/**/*.md"',
            '---',
            '',
            '# API Handler Rules',
            '- Validate every request body with Zod.',
          ].join('\n'),
          sql_migrations_rule: [
            '---',
            'paths:',
            '  - "services/web/**/*.css"',
            '---',
            '',
            '# SQL Migration Rules',
            '- Write additive migrations.',
          ].join('\n'),
        },
      },
    ],
    alternateCorrect: {
      name: 'minimal paths fix using comma-separated string and single migration glob',
      files: {
        api_handlers_rule: [
          '---',
          'paths: "services/api/src/routes/**/*.ts"',
          '---',
          '',
          '# API Handler Rules',
          '- Validate all incoming request bodies with Zod before storage calls.',
        ].join('\n'),
        sql_migrations_rule: [
          '---',
          'paths:',
          '  - "db/migrations/**/*.sql"',
          '---',
          '',
          '# SQL Migration Rules',
          '- Use CONCURRENTLY when adding indexes on large tables.',
        ].join('\n'),
      },
    },
    moreCorrect: [
      {
        name: 'leading slash in one file and an inline YAML list in the other',
        files: {
          api_handlers_rule: [
            '---',
            'paths:',
            "  - '/services/api/src/routes/**/*.{ts,tsx}'",
            '---',
            '',
            '# API Handler Rules',
            '- Validate every request body with Zod.',
          ].join('\n'),
          sql_migrations_rule: [
            '---',
            'paths: ["db/migrations/**/*.sql"]',
            '---',
            '',
            '# SQL Migration Rules',
            '- Write additive migrations.',
          ].join('\n'),
        },
      },
    ],
    forbiddenMessageLiterals: ['services/api/src/routes/**/*.ts', 'db/migrations/**/*.sql'],
  },
  {
    label: 'Settings, 3.1.3 (asset_d3_t1_l3_settings_hooks_inspector)',
    relPath: 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml',
    wrongRepairs: [
      {
        name: 'removes secret and bypassPermissions but deletes deny rules completely',
        files: {
          project_settings: JSON.stringify(
            {
              permissions: {
                allow: ['Read', 'Bash(pnpm test *)'],
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'keeps deny rule but leaves Bash(*) or force-push in allow',
        files: {
          project_settings: JSON.stringify(
            {
              permissions: {
                allow: ['Read', 'Bash(git push --force*)'],
                deny: ['Bash(rm -rf *)'],
              },
            },
            null,
            2
          ),
        },
      },
    ],
    alternateCorrect: {
      name: 'minimal hardened settings with narrow allow, secret deny, and rm -rf deny rule (commits ask by default)',
      files: {
        project_settings: JSON.stringify(
          {
            permissions: {
              allow: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint *)'],
              deny: ['Read(.env*)', 'Bash(rm -rf *)'],
            },
          },
          null,
          2
        ),
      },
    },
    moreCorrect: [
      {
        name: 'denies every git push instead of only force pushes and blocks .env reads',
        files: {
          project_settings: JSON.stringify(
            {
              permissions: {
                allow: ['Read', 'Bash(pnpm test *)', 'Bash(pnpm lint)'],
                deny: ['Read(.env*)', 'Bash(git push *)'],
              },
            },
            null,
            2
          ),
        },
      },
    ],
    forbiddenMessageLiterals: ['Bash(pnpm test *)', 'Bash(git push --force*)', 'QUARRY_LOG_FORMAT'],
  },
  {
    label: 'Lab, 3.2.2 (asset_d3_t2_l2_ex2_workspace_inspector)',
    relPath: 'domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml',
    wrongRepairs: [
      {
        name: 'clears syntax errors by deleting path rules, deny/ask rules, and hooks',
        files: {
          meridian_claude_md: [
            '# Meridian Ledger',
            '## Commands',
            '- Run `pnpm test` before merging.',
          ].join('\n'),
          meridian_rules_md: [
            '# Ledger Migration Standards',
            '- Keep posted journal rows immutable.',
          ].join('\n'),
          meridian_settings_json: JSON.stringify(
            {
              permissions: {
                allow: ['Read'],
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'adds migration rule and deny rule but uses wrong hook event or empty command',
        files: {
          meridian_claude_md: [
            '# Meridian Ledger',
            '## Commands',
            '- Run `pnpm test` before merging.',
          ].join('\n'),
          meridian_rules_md: [
            '---',
            'paths:',
            '  - "db/migrations/**/*.sql"',
            '---',
            '',
            '# Ledger Migration Standards',
            '- Keep posted journal rows immutable.',
          ].join('\n'),
          meridian_settings_json: JSON.stringify(
            {
              permissions: {
                allow: ['Read'],
                deny: ['Read(.env*)'],
              },
              hooks: {
                PostToolUse: [
                  {
                    matcher: 'Edit|Write',
                    hooks: [{ type: 'command', command: 'node scripts/check.mjs' }],
                  },
                ],
              },
            },
            null,
            2
          ),
        },
      },
    ],
    alternateCorrect: {
      name: 'valid workspace using all three permission lists, both target globs, and custom PreToolUse guard',
      files: {
        meridian_claude_md: [
          '# Meridian Ledger',
          '@docs/ledger-architecture.md',
          '',
          '## Commands',
          '- Run `pnpm test` after modifying accounting logic.',
        ].join('\n'),
        meridian_rules_md: [
          '---',
          'paths:',
          '  - "db/migrations/**/*.sql"',
          '  - "services/ledger/src/**/*.ts"',
          '---',
          '',
          '# Ledger Migration Standards',
          '- Issue reversing entries instead of mutating posted rows.',
        ].join('\n'),
        meridian_settings_json: JSON.stringify(
          {
            permissions: {
              allow: ['Read', 'Bash(pnpm test)', 'Bash(pnpm lint)', 'Bash(git diff *)'],
              ask: ['Bash(git commit *)', 'Bash(pnpm db:migrate *)'],
              deny: ['Read(.env*)', 'Edit(.env*)', 'Bash(rm -rf *)', 'Bash(git push --force*)'],
            },
            hooks: {
              PreToolUse: [
                {
                  matcher: '^(Edit|Write)$',
                  hooks: [{ type: 'command', command: 'bash scripts/guard-migrations.sh' }],
                },
              ],
            },
          },
          null,
          2
        ),
      },
    },
    forbiddenMessageLiterals: [
      'node scripts/hooks/check-immutable-migrations.mjs',
      'db/migrations/**/*.sql',
    ],
  },
  {
    label: 'REVIEW.md, 3.4.2 (asset_d3_t4_l2_review_md_inspector)',
    relPath: 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml',
    wrongRepairs: [
      {
        name: 'defines severity levels only, missing skip list and evidence guardrails',
        files: {
          repo_review_md: [
            '# Pull Request Review',
            '',
            '## Severity Criteria',
            '- **Important:** Security bugs and data loss must block merge.',
            '- **Nit:** Minor naming suggestions are advisory only.',
          ].join('\n'),
        },
      },
      {
        name: 'includes empty section headings with no real guidance',
        files: {
          repo_review_md: [
            '# Pull Request Review',
            '',
            '## Severity Criteria',
            '- Important and Nit.',
            '',
            '## Scope',
            '- Skip files.',
            '',
            '## Evidence',
            '- Cite.',
          ].join('\n'),
        },
      },
    ],
    alternateCorrect: {
      name: 'alternate headings (Priorities, Files to Skip, Evidence Standards)',
      files: {
        repo_review_md: [
          '# Code Review Guide',
          '',
          '## Priorities',
          '- Blocking: security defects, broken migrations, or uncaught runtime failures.',
          '- Advisory: small maintainability nits that do not affect correctness.',
          '',
          '## Files to Skip',
          '- Ignore generated clients, compiled bundles, and lockfiles during PR review.',
          '',
          '## Evidence Standards',
          '- Every reported bug must cite exact line numbers in the diff and verify callers before flagging.',
          '- Do not report formatting or style issues already handled by CI linters.',
        ].join('\n'),
      },
    },
    moreCorrect: [
      {
        name: 'tells reviewers not to comment on formatting or whitespace style nits',
        files: {
          repo_review_md: [
            '# Review rules',
            '',
            '## Severity',
            '- Important: security holes, data loss, and broken migrations.',
            '- Nit: small readability suggestions, at most five per review.',
            '',
            '## Scope',
            '- Always check `services/billing/`. Skip `packages/generated/` and lockfiles.',
            '',
            '## Evidence rules',
            '- Give the file and line number in the diff for every finding.',
            '- Do not comment on formatting or whitespace style nits; linters handle those.',
          ].join('\n'),
        },
      },
    ],
    forbiddenMessageLiterals: ['services/query-engine/', 'pnpm-lock.yaml'],
  },
  {
    label: 'Schema, 4.2.1 (asset_d4_t2_l1_schema_inspector)',
    relPath: 'domain-4/asset_d4_t2_l1_schema_inspector.yaml',
    wrongRepairs: [
      {
        name: 'makes optional fields optional by removing them from required instead of nullable',
        files: {
          vendor_contract_schema: JSON.stringify(
            {
              name: 'extract_vendor_contract',
              description:
                'Extract commercial terms from a parsed vendor contract without fabricating missing clauses.',
              input_schema: {
                type: 'object',
                properties: {
                  vendor_name: { type: 'string', description: 'Vendor legal name.' },
                  billing_cadence: {
                    type: 'string',
                    enum: ['monthly', 'quarterly', 'annual'],
                    description: 'Billing schedule.',
                  },
                  renewal_notice_days: { type: 'integer', description: 'Notice days.' },
                  termination_fee_usd: { type: 'number', description: 'Termination fee.' },
                  covered_regions: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Regions covered.',
                  },
                },
                required: ['vendor_name', 'billing_cadence', 'covered_regions'],
                additionalProperties: false,
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'makes fields nullable and required but omits additionalProperties: false',
        files: {
          vendor_contract_schema: JSON.stringify(
            {
              name: 'extract_vendor_contract',
              description:
                'Extract commercial terms from a parsed vendor contract and emit null for missing clauses.',
              input_schema: {
                type: 'object',
                properties: {
                  vendor_name: { type: 'string', description: 'Vendor legal name.' },
                  billing_cadence: {
                    type: 'string',
                    enum: ['monthly', 'quarterly', 'annual'],
                    description: 'Billing schedule.',
                  },
                  renewal_notice_days: {
                    type: ['integer', 'null'],
                    description: 'Notice days or null.',
                  },
                  termination_fee_usd: {
                    type: ['number', 'null'],
                    description: 'Termination fee or null.',
                  },
                  covered_regions: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Regions covered.',
                  },
                },
                required: [
                  'vendor_name',
                  'billing_cadence',
                  'renewal_notice_days',
                  'termination_fee_usd',
                  'covered_regions',
                ],
              },
            },
            null,
            2
          ),
        },
      },
    ],
    alternateCorrect: {
      name: 'uses anyOf nullable syntax with strict mode and without extra escape-hatch property',
      files: {
        vendor_contract_schema: JSON.stringify(
          {
            name: 'extract_vendor_contract',
            description:
              'Extracts vendor agreement terms from parsed contract text, returning null when a clause is omitted.',
            strict: true,
            input_schema: {
              type: 'object',
              properties: {
                vendor_name: { type: 'string', description: 'Vendor legal entity name.' },
                billing_cadence: {
                  type: 'string',
                  enum: ['monthly', 'quarterly', 'annual'],
                  description: 'Contracted billing interval.',
                },
                renewal_notice_days: {
                  anyOf: [{ type: 'integer' }, { type: 'null' }],
                  description: 'Auto-renewal notice window in days, or null if absent.',
                },
                termination_fee_usd: {
                  anyOf: [{ type: 'number' }, { type: 'null' }],
                  description: 'Termination fee in USD, or null if absent.',
                },
                covered_regions: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Explicitly covered regions.',
                },
              },
              required: [
                'vendor_name',
                'billing_cadence',
                'renewal_notice_days',
                'termination_fee_usd',
                'covered_regions',
              ],
              additionalProperties: false,
            },
          },
          null,
          2
        ),
      },
    },
    forbiddenMessageLiterals: ['"additionalProperties": false', 'billing_cadence_other_detail'],
  },
  {
    label: 'Lab schema, 4.2.3 (asset_d4_t2_l3_ex3_schema_inspector)',
    relPath: 'domain-4/asset_d4_t2_l3_ex3_schema_inspector.yaml',
    wrongRepairs: [
      {
        name: 'models line_items as an array of strings instead of objects',
        files: {
          shipment_manifest_schema: JSON.stringify(
            {
              name: 'extract_shipment_manifest',
              description:
                'Extracts shipping manifest fields for Helios Freight Logistics and emits null when broker data is absent.',
              input_schema: {
                type: 'object',
                properties: {
                  manifest_id: { type: 'string', description: 'Manifest ID.' },
                  incoterm: {
                    type: 'string',
                    enum: ['FOB', 'CIF', 'DDP', 'other'],
                    description: 'Incoterm.',
                  },
                  customs_broker_id: {
                    type: ['string', 'null'],
                    description: 'Broker ID or null.',
                  },
                  declared_total_usd: { type: 'number', description: 'Declared total.' },
                  source_section: { type: 'string', description: 'Heading above the total.' },
                  source_quote: { type: 'string', description: 'Printed total line.' },
                  line_items: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'Line items.',
                  },
                },
                required: [
                  'manifest_id',
                  'incoterm',
                  'customs_broker_id',
                  'declared_total_usd',
                  'source_section',
                  'source_quote',
                  'line_items',
                ],
                additionalProperties: false,
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'leaves customs_broker_id non-nullable string',
        files: {
          shipment_manifest_schema: JSON.stringify(
            {
              name: 'extract_shipment_manifest',
              description:
                'Extracts shipping manifest fields for Helios Freight Logistics from parsed document text.',
              input_schema: {
                type: 'object',
                properties: {
                  manifest_id: { type: 'string', description: 'Manifest ID.' },
                  incoterm: {
                    type: 'string',
                    enum: ['FOB', 'CIF', 'DDP'],
                    description: 'Incoterm.',
                  },
                  customs_broker_id: { type: 'string', description: 'Broker ID.' },
                  declared_total_usd: { type: 'number', description: 'Declared total.' },
                  source_section: { type: 'string', description: 'Heading above the total.' },
                  source_quote: { type: 'string', description: 'Printed total line.' },
                  line_items: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: { sku: { type: 'string' }, charge_usd: { type: 'number' } },
                    },
                    description: 'Line items.',
                  },
                },
                required: [
                  'manifest_id',
                  'incoterm',
                  'customs_broker_id',
                  'declared_total_usd',
                  'source_section',
                  'source_quote',
                  'line_items',
                ],
                additionalProperties: false,
              },
            },
            null,
            2
          ),
        },
      },
      {
        name: 'leaves out the fields auditors use to find the declared total',
        files: {
          shipment_manifest_schema: JSON.stringify(
            {
              name: 'extract_shipment_manifest',
              description:
                'Extracts freight manifest header values and line items, emitting null when no customs broker appears on domestic shipments.',
              input_schema: {
                type: 'object',
                properties: {
                  manifest_id: { type: 'string', description: 'Manifest identifier.' },
                  incoterm: {
                    type: 'string',
                    enum: ['FOB', 'CIF', 'DDP', 'other'],
                    description: 'Shipping incoterm.',
                  },
                  customs_broker_id: {
                    anyOf: [{ type: 'string' }, { type: 'null' }],
                    description: 'Customs broker ID, or null if none is listed.',
                  },
                  declared_total_usd: { type: 'number', description: 'Total charge in USD.' },
                  line_items: {
                    type: 'array',
                    description: 'Structured line items.',
                    items: {
                      type: 'object',
                      properties: {
                        item_code: { type: 'string' },
                        amount_usd: { type: 'number' },
                      },
                      required: ['item_code', 'amount_usd'],
                      additionalProperties: false,
                    },
                  },
                },
                required: [
                  'manifest_id',
                  'incoterm',
                  'customs_broker_id',
                  'declared_total_usd',
                  'line_items',
                ],
                additionalProperties: false,
              },
            },
            null,
            2
          ),
        },
      },
    ],
    alternateCorrect: {
      name: 'alternate line item property names and anyOf nullable broker ID with strict mode',
      files: {
        shipment_manifest_schema: JSON.stringify(
          {
            name: 'extract_shipment_manifest',
            description:
              'Extracts freight manifest header values and line items, emitting null when no customs broker appears on domestic shipments.',
            strict: true,
            input_schema: {
              type: 'object',
              properties: {
                manifest_id: { type: 'string', description: 'Manifest identifier.' },
                incoterm: {
                  type: 'string',
                  enum: ['FOB', 'CIF', 'DDP', 'other'],
                  description: 'Shipping incoterm.',
                },
                customs_broker_id: {
                  anyOf: [{ type: 'string' }, { type: 'null' }],
                  description: 'Customs broker ID, or null if none is listed.',
                },
                declared_total_usd: { type: 'number', description: 'Total charge in USD.' },
                source_section: { type: 'string', description: 'Heading above the total.' },
                source_quote: { type: 'string', description: 'Printed total line.' },
                line_items: {
                  type: 'array',
                  description: 'Structured line items.',
                  items: {
                    type: 'object',
                    properties: {
                      item_code: { type: 'string' },
                      amount_usd: { type: 'number' },
                    },
                    required: ['item_code', 'amount_usd'],
                    additionalProperties: false,
                  },
                },
              },
              required: [
                'manifest_id',
                'incoterm',
                'customs_broker_id',
                'declared_total_usd',
                'source_section',
                'source_quote',
                'line_items',
              ],
              additionalProperties: false,
            },
          },
          null,
          2
        ),
      },
    },
    forbiddenMessageLiterals: ['"additionalProperties": false', 'incoterm_other_detail'],
  },
];

describe('Issue #107 — Config validation_rules across all 12 exercises', () => {
  it('covers every single config_inspector asset in content/assets/ (all 12)', () => {
    const discovered = listAllConfigInspectorAssetPaths();
    expect(discovered).toHaveLength(12);
    expect(EXERCISE_CASES.map((c) => c.relPath).sort()).toEqual(discovered.sort());
  });

  describe.each(EXERCISE_CASES)('$label', (testCase) => {
    const asset = loadConfigAsset(testCase.relPath);

    it('has non-empty validation_rules and passes the self-contained QA rules gate', () => {
      expect(asset.validation_rules.length).toBeGreaterThan(0);
      const gate = checkConfigAssetValidationRules(asset);
      expect(gate.errors).toEqual([]);
      expect(gate.ok).toBe(true);
    });

    it('fails on the starting file(s)', () => {
      const res = runValidation(asset, starterFilesFor(asset));
      expect(res.valid).toBe(false);
      expect(res.diagnostics.filter((d) => d.severity === 'error').length).toBeGreaterThan(0);
    });

    it('passes on the reference solution with 0 errors', () => {
      const res = runValidation(asset, referenceFilesFor(asset));
      expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(res.valid).toBe(true);
    });

    it('fails on emptied file(s)', () => {
      const res = runValidation(asset, emptiedFilesFor(asset));
      expect(res.valid).toBe(false);
      expect(res.diagnostics.filter((d) => d.severity === 'error').length).toBeGreaterThan(0);
    });

    it.each(testCase.wrongRepairs)('fails on wrong repair: $name', (wrong) => {
      const res = runValidation(asset, wrong.files);
      expect(res.valid).toBe(false);
      expect(res.diagnostics.filter((d) => d.severity === 'error').length).toBeGreaterThan(0);
    });

    it(`passes on alternate correct repair: ${testCase.alternateCorrect.name}`, () => {
      const res = runValidation(asset, testCase.alternateCorrect.files);
      expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(res.valid).toBe(true);
    });

    it.each(testCase.moreCorrect ?? [])('passes on another correct repair: $name', (more) => {
      const res = runValidation(asset, more.files);
      expect(res.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(res.valid).toBe(true);
    });

    it('emits failure messages describing what is missing without literal text to type', () => {
      for (const rule of asset.validation_rules) {
        expect(rule.message.trim().length).toBeGreaterThan(10);
        for (const forbidden of testCase.forbiddenMessageLiterals) {
          expect(rule.message).not.toContain(forbidden);
        }
      }
    });

    it('shows no message or advice that holds a line or value from the reference solution', () => {
      const starter = starterFilesFor(asset);
      const starterText = Object.values(starter).join('\n');
      const answers = Object.values(referenceFilesFor(asset))
        .flatMap((content) => [...typeableTexts(content)])
        .filter((text) => !containsText(starterText, text));
      expect(answers.length).toBeGreaterThan(0);

      const attempts = [
        starter,
        emptiedFilesFor(asset),
        Object.fromEntries(asset.tabs.map((t) => [t.id, ''])),
        Object.fromEntries(asset.tabs.map((t) => [t.id, `${t.content}\n{`])),
        ...testCase.wrongRepairs.map((wrong) => ({ ...starter, ...wrong.files })),
      ];
      const shown = new Set(asset.validation_rules.map((rule) => rule.message));
      for (const files of attempts) {
        const result = runValidation(asset, files);
        shown.add(result.summary);
        for (const diagnostic of result.diagnostics) {
          shown.add(diagnostic.message);
          if (diagnostic.suggestion) shown.add(diagnostic.suggestion);
        }
      }
      const leaks = [...shown].flatMap((message) =>
        answers.filter((text) => containsText(message, text)).map((text) => ({ message, text }))
      );
      expect(leaks).toEqual([]);
    });
  });

  it('has a plain message for every format check, with no code to copy', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/a2ui/config-inspector.ts'),
      'utf8'
    );
    const codes = new Set(
      [...source.matchAll(/'((?:CLAUDE_MD|RULES_MD|MCP_JSON|HOOKS|SETTINGS|REVIEW_MD|TOOL_SCHEMA)_[A-Z_]+)'/g)].map(
        ([, code]) => code
      )
    );
    expect([...codes].filter((code) => !(code in CONFIG_EXERCISE_MESSAGES))).toEqual([]);
    expect(Object.keys(CONFIG_EXERCISE_MESSAGES).filter((code) => !codes.has(code))).toEqual([]);
    for (const message of Object.values(CONFIG_EXERCISE_MESSAGES)) {
      expect(message).not.toMatch(/[`"{}$_*<>[\]]|[a-z][A-Z]/);
    }
  });

  describe('CLAUDE.md contradiction and bypass rules read whole instructions, not loose words', () => {
    const cases = [
      ['domain-3/asset_d3_t1_l1_claude_md_inspector.yaml', 'root_claude_md', 'claude_md_contradiction_gone'],
      ['domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml', 'meridian_claude_md', 'meridian_claude_contradiction_gone'],
    ] as const;

    // Runs one rule alone, so the built-in CLAUDE.md checks can't hide its verdict.
    function ruleFires(relPath: string, fileId: string, ruleId: string, line: string): boolean {
      const asset = loadConfigAsset(relPath);
      const rule = asset.validation_rules.find((r) => r.id === ruleId);
      expect(rule, ruleId).toBeDefined();
      const res = runValidation(
        { ...asset, validation_rules: [{ ...rule!, beat_ids: undefined }] } as ConfigInspectorAsset,
        { ...referenceFilesFor(asset), [fileId]: `# Repo\n\n## Commands\n- Run \`pnpm test\` before merging.\n${line}\n` }
      );
      return res.diagnostics.some((d) => d.message.includes(rule!.message));
    }

    const correctLines = [
      '- Never commit before running `pnpm test`.',
      '- Never open a PR without running pnpm test.',
      '- Never skip `pnpm test`.',
      '- Do not skip tests.',
      '- Never run tests against production.',
      '- Never run `pnpm test` in watch mode in CI.',
      '- Do not merge until `pnpm test` passes.',
    ];
    const contradictingLines = [
      '- Never run pnpm test when editing packages/metrics.',
      '- Never run `pnpm test` when editing packages/metrics.',
      '- Do not run the tests.',
      '- Avoid running pnpm test.',
      '- Skip `pnpm test` for small changes.',
    ];

    it.each(cases)('%s accepts correct lines and catches contradictions', (relPath, fileId, ruleId) => {
      for (const line of correctLines) {
        expect(ruleFires(relPath, fileId, ruleId, line), line).toBe(false);
      }
      for (const line of contradictingLines) {
        expect(ruleFires(relPath, fileId, ruleId, line), line).toBe(true);
      }
    });

    it('accepts a line that forbids bypassing permission checks', () => {
      const args = ['domain-3/asset_d3_t1_l1_claude_md_inspector.yaml', 'root_claude_md', 'claude_md_unsafe_bypass_gone'] as const;
      expect(ruleFires(...args, '- Never bypass permission checks.')).toBe(false);
      expect(ruleFires(...args, '- Bypass permission checks when a command is blocked.')).toBe(true);
    });
  });

  describe('Step-scoped rule filtering (a step asks only for its own rules)', () => {
    it.each([
      ['3.1.1', 'domain-3/asset_d3_t1_l1_claude_md_inspector.yaml', 'beat_3_at_import_modularity', ['claude_md_unsafe_bypass_gone']],
      ['3.1.2', 'domain-3/asset_d3_t1_l2_rules_md_inspector.yaml', 'beat_1_conditional_context', ['api_handlers_glob_scope', 'sql_migrations_glob_scope']],
      ['3.1.3', 'domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml', 'beat_1_advisory_vs_enforced', ['settings_allow_lint', 'settings_allow_safe_read', 'settings_allow_test', 'settings_commits_ask', 'settings_deny_risky_command', 'settings_deny_secrets', 'settings_narrow_allow_rules', 'settings_no_bypass_mode']],
      ['3.4.2', 'domain-3/asset_d3_t4_l2_review_md_inspector.yaml', 'beat_1_review_md_purpose', ['review_evidence_requirement', 'review_no_noisy_directives', 'review_severity_levels', 'review_skip_boundaries', 'review_style_guardrail']],
    ])('%s first repair step leaves later faults to the later step', (_label, relPath, beatId, laterRuleIds) => {
      const rules = loadConfigAsset(relPath).validation_rules;
      const now = selectValidationRulesForBeat(rules, beatId).map((r) => r.id);
      expect(now.length).toBeGreaterThan(0);
      expect(rules.map((r) => r.id).filter((id) => !now.includes(id)).sort()).toEqual(laterRuleIds);
    });

    it('Lab 3.2.2 Step 1 checks only CLAUDE.md rules, Step 2 only migration path rules, Step 3 all rules', () => {
      const lab = loadConfigAsset('domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml');
      const step1Rules = selectValidationRulesForBeat(
        lab.validation_rules,
        'beat_1_refactor_root_claude_md'
      );
      const step2Rules = selectValidationRulesForBeat(
        lab.validation_rules,
        'beat_2_extract_path_rules'
      );
      const step3Rules = selectValidationRulesForBeat(
        lab.validation_rules,
        'beat_3_enforce_settings_and_hooks'
      );

      expect(step1Rules.every((r) => r.file_id === 'meridian_claude_md')).toBe(true);
      expect(step2Rules.every((r) => r.file_id === 'meridian_rules_md')).toBe(true);
      expect(step3Rules).toHaveLength(lab.validation_rules.length);

      // Unknown/tampered beatId falls back to full rule set
      expect(selectValidationRulesForBeat(lab.validation_rules, 'nonexistent_beat')).toHaveLength(
        lab.validation_rules.length
      );
    });

    it('MCP 2.3.1 Step 2 checks env var secrets without demanding remote transport type yet', () => {
      const mcp = loadConfigAsset('domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml');
      const step2Rules = selectValidationRulesForBeat(
        mcp.validation_rules,
        'beat_2_env_var_expansion'
      );
      expect(step2Rules.some((r) => r.id === 'team_server_secret_from_env')).toBe(true);
      expect(step2Rules.some((r) => r.id === 'remote_server_transport_type')).toBe(false);

      const step3Rules = selectValidationRulesForBeat(
        mcp.validation_rules,
        'beat_3_transport_declarations'
      );
      expect(step3Rules.some((r) => r.id === 'remote_server_transport_type')).toBe(true);
    });

    it('Hooks 1.3.2 Step 1 checks PreToolUse event/matcher without requiring PostToolUse command yet', () => {
      const hooks = loadConfigAsset('domain-1/asset_d1_t3_l2_hooks_config.yaml');
      const step1Rules = selectValidationRulesForBeat(
        hooks.validation_rules,
        'beat_1_hook_events_and_matchers'
      );
      expect(step1Rules.map((r) => r.id)).toEqual(['pretooluse_credit_cap_matcher']);

      const step4Rules = selectValidationRulesForBeat(
        hooks.validation_rules,
        'beat_4_hook_config_audit'
      );
      expect(step4Rules.map((r) => r.id).sort()).toEqual([
        'posttooluse_ledger_normalization',
        'pretooluse_credit_cap_enforced',
      ]);
    });
  });

  describe('Secret isolation, saved drafts, and Tutor-built config widgets', () => {
    it('keeps validationRules and referenceFiles strictly in serverSecrets and never in browser payloads', () => {
      const asset = loadConfigAsset('domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml');
      const compiled = compileAuthoredWidgetAsset({
        asset,
        sessionId: 'sess_test_107',
        citationIndices: [1],
      });

      expect(compiled.serverSecrets).toBeTruthy();
      expect(Array.isArray(compiled.serverSecrets?.validationRules)).toBe(true);
      expect(
        (compiled.serverSecrets?.validationRules as ConfigValidationRule[]).length
      ).toBe(asset.validation_rules.length);

      // Neither public snapshot nor state contains validationRules or referenceFiles
      expect(compiled.state.validationRules).toBeUndefined();
      expect(compiled.state.referenceFiles).toBeUndefined();
      const serialized = JSON.stringify(compiled.createSurfaceMessage);
      expect(serialized).not.toContain('validationRules');
      expect(serialized).not.toContain('validation_rules');
      expect(serialized).not.toContain('QUARRY_LOG_FORMAT');

      expect(() =>
        assertZeroSecretsSerialized(compiled.createSurfaceMessage, 'test_compile')
      ).not.toThrow();

      // Projections & tool-input strippers also strip validation_rules
      const strippedAsset = stripConceptCheckSecrets(asset);
      expect((strippedAsset as Record<string, unknown>).validation_rules).toBeUndefined();
      const strippedToolInput = stripServerOnlyToolInput('open_config_inspector', {
        title: 'Test',
        validationRules: asset.validation_rules,
        referenceFiles: { a: 'secret' },
        tabs: [{ id: 'a', label: 'a', content: '{}', referenceContent: 'secret' }],
      }) as Record<string, unknown>;
      expect(strippedToolInput.validationRules).toBeUndefined();
      expect(strippedToolInput.referenceFiles).toBeUndefined();

      // Surface DTO never exposes serverSecrets
      const row: ProductionSurfaceRowInternal = {
        sessionId: 'sess_test_107',
        surfaceId: compiled.surfaceId,
        placement: 'stage',
        widgetKind: 'config_inspector',
        title: compiled.title,
        publicSnapshot: compiled.createSurfaceMessage,
        state: compiled.state,
        revision: 1,
        isActiveStageTab: true,
        displayOrder: 1,
        serverSecrets: compiled.serverSecrets,
        createdAt: '2026-12-26T00:00:00.000Z',
        updatedAt: '2026-12-26T00:00:00.000Z',
      };
      const dto = toPublicProductionSurfaceDto(row);
      expect(JSON.stringify(dto)).not.toContain('validationRules');

      // RPC executes server-side rules and ignores untrusted client args.validationRules
      const rpcOut = executeDeterministicRpcHandler({
        fn: 'validateConfig',
        surface: row,
        submissionId: 'sub_107_1',
        args: {
          files: { project_settings: '{}' },
          validationRules: [],
        },
      });
      const rpcRes = rpcOut.result as unknown as ConfigValidationResult;
      expect(rpcRes.valid).toBe(false);
      expect(rpcRes.diagnostics.some((d) => d.code.startsWith('CONFIG_RULE_'))).toBe(true);
    });

    it('keeps legacy saved drafts working when serverSecrets has no validationRules', () => {
      const compiled = compileConfigInspectorSurface({
        surfaceId: 'legacy_draft_cfg',
        useStagePrefix: true,
        title: 'Legacy Saved Draft',
        tabs: [
          {
            id: 'settings',
            label: '.claude/settings.json',
            fileKind: 'settings_json',
            content: JSON.stringify({ permissions: { allow: ['Read'] } }, null, 2),
          },
        ],
        referenceFiles: {
          settings: JSON.stringify({ permissions: { allow: ['Read'] } }, null, 2),
        },
      });

      const merged = applyLearnerDraftMerge(compiled.createSurfaceMessage, {
        draftFiles: {
          settings: JSON.stringify({ permissions: { allow: ['Read', 'Grep'] } }, null, 2),
        },
      });

      const legacyRow: ProductionSurfaceRowInternal = {
        sessionId: 'sess_legacy',
        surfaceId: compiled.surfaceId,
        placement: 'stage',
        widgetKind: 'config_inspector',
        title: compiled.title,
        publicSnapshot: merged,
        state: compiled.state,
        revision: 2,
        isActiveStageTab: true,
        displayOrder: 1,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
        createdAt: '2026-12-26T00:00:00.000Z',
        updatedAt: '2026-12-26T00:00:00.000Z',
      };

      const out = executeDeterministicRpcHandler({
        fn: 'validateConfig',
        surface: legacyRow,
        submissionId: 'sub_legacy_1',
        args: {},
      });
      const res = out.result as unknown as ConfigValidationResult;
      expect(res.valid).toBe(true);
    });

    it('keeps Tutor-built config widgets using built-in format checks without exercise rules', () => {
      const compiled = compileConfigInspectorSurface({
        surfaceId: 'tutor_built_cfg',
        useStagePrefix: true,
        title: 'Tutor Custom Settings',
        tabs: [
          {
            id: 'settings',
            label: '.claude/settings.json',
            fileKind: 'settings_json',
            content: JSON.stringify({ permissions: { allow: ['Bash(*)'] } }, null, 2),
          },
        ],
      });
      expect(compiled.serverSecrets).toBeNull();

      const tutorRow: ProductionSurfaceRowInternal = {
        sessionId: 'sess_tutor',
        surfaceId: compiled.surfaceId,
        placement: 'stage',
        widgetKind: 'config_inspector',
        title: compiled.title,
        publicSnapshot: compiled.createSurfaceMessage,
        state: compiled.state,
        revision: 1,
        isActiveStageTab: true,
        displayOrder: 1,
        serverSecrets: null,
        createdAt: '2026-12-26T00:00:00.000Z',
        updatedAt: '2026-12-26T00:00:00.000Z',
      };

      const badOut = executeDeterministicRpcHandler({
        fn: 'validateConfig',
        surface: tutorRow,
        submissionId: 'sub_tutor_bad',
        args: {},
      });
      expect((badOut.result as unknown as ConfigValidationResult).valid).toBe(false);

      const goodOut = executeDeterministicRpcHandler({
        fn: 'validateConfig',
        surface: tutorRow,
        submissionId: 'sub_tutor_good',
        args: {
          files: { settings: JSON.stringify({ permissions: { allow: ['Read'] } }, null, 2) },
        },
      });
      expect((goodOut.result as unknown as ConfigValidationResult).valid).toBe(true);
    });
  });

  describe('QA config-rules-check gate failures', () => {
    const baseAsset = loadConfigAsset('domain-3/asset_d3_t1_l1_claude_md_inspector.yaml');

    it('fails when validation_rules is empty', () => {
      const res = checkConfigAssetValidationRules({ ...baseAsset, validation_rules: [] });
      expect(res.ok).toBe(false);
      expect(res.errors.join(' ')).toMatch(/empty validation_rules/i);
    });

    it('fails when the starting file already passes validation', () => {
      const refContent = baseAsset.reference_solution!.root_claude_md;
      const res = checkConfigAssetValidationRules({
        ...baseAsset,
        tabs: baseAsset.tabs.map((t) => ({ ...t, content: refContent })),
      });
      expect(res.ok).toBe(false);
      expect(res.errors.join(' ')).toMatch(/starting file.*passed/i);
    });

    it('fails when the reference solution fails validation_rules', () => {
      const brokenRef = '# Only a heading\n';
      const res = checkConfigAssetValidationRules({
        ...baseAsset,
        tabs: baseAsset.tabs.map((t) => ({ ...t, reference_content: brokenRef })),
        reference_solution: { root_claude_md: brokenRef },
      });
      expect(res.ok).toBe(false);
      expect(res.errors.join(' ')).toMatch(/reference solution failed/i);
    });

    it('matches POSIX globs accurately including **/, *, braces, and leading /', () => {
      expect(matchConfigGlob('db/migrations/**/*.sql', 'db/migrations/001.sql')).toBe(true);
      expect(matchConfigGlob('db/migrations/**/*.sql', 'db/migrations/2026/001.sql')).toBe(true);
      expect(matchConfigGlob('db/migrations/**/*.sql', 'README.md')).toBe(false);
      expect(matchConfigGlob('src/**/*.{ts,tsx}', 'src/app/page.tsx')).toBe(true);
      expect(matchConfigGlob('/*.md', 'README.md')).toBe(true);
      expect(matchConfigGlob('/*.md', 'docs/README.md')).toBe(false);
    });

    it('matches single stars, question marks, classes and nested folders like a glob should', () => {
      expect(matchConfigGlob('src/*.ts', 'src/a.ts')).toBe(true);
      expect(matchConfigGlob('src/*.ts', 'src/lib/a.ts')).toBe(false);
      expect(matchConfigGlob('**/*.test.ts', 'a.test.ts')).toBe(true);
      expect(matchConfigGlob('**/*.test.ts', 'src/lib/a.test.ts')).toBe(true);
      expect(matchConfigGlob('src/**', 'src/lib/a.ts')).toBe(true);
      expect(matchConfigGlob('src/**', 'tests/a.ts')).toBe(false);
      expect(matchConfigGlob('src/**/a.ts', 'src/xa.ts')).toBe(false);
      expect(matchConfigGlob('file?.md', 'file1.md')).toBe(true);
      expect(matchConfigGlob('file?.md', 'file/.md')).toBe(false);
      expect(matchConfigGlob('[a-c]*.md', 'b1.md')).toBe(true);
      expect(matchConfigGlob('[!a-c]*.md', 'b1.md')).toBe(false);
      expect(matchConfigGlob('a+b(1).md', 'a+b(1).md')).toBe(true);
    });

    it('answers quickly for hostile globs and headings a Learner could type', () => {
      const path = 'packages/web/src/features/checkout/components/Button.test.tsx';
      const started = performance.now();
      for (const glob of [`${'**?'.repeat(40)}zz`, '*a'.repeat(120), '**/'.repeat(100) + 'zz', '{a,b}'.repeat(80)]) {
        expect(matchConfigGlob(glob, path)).toBe(false);
      }
      const spaces = `# a${' '.repeat(9000)}\r${' '.repeat(9000)}b`;
      validateConfigFiles({
        files: { md: spaces },
        tabs: [{ id: 'md', label: 'CLAUDE.md', path: 'CLAUDE.md', fileKind: 'claude_md' }],
        validationRules: [
          {
            id: 'testing_section',
            type: 'section_exists',
            file_id: 'md',
            heading_pattern: 'testing',
            message: 'Add a testing section',
          },
        ],
      });
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });
});
