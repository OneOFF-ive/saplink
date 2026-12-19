import { ooTarget } from './adt-uri.js';
import { sourceUpdateFields } from './source-edit.js';
import { z } from 'zod';
import { qualitySchemas, qualityDescriptions } from './quality-tools.js';
import { repositorySchemas, repositoryDescriptions } from './repository-query.js';
import { enhancementTypes } from './enhancements.js';
import { tableQuerySchema, sqlQuerySchema } from './data-query.js';
import { functionModuleSyntaxHelp } from './function-help.js';
import { requestTimeoutSchema } from './request-timeout.js';

// Approval tickets belong to the built-in client, never to CLI/MCP contracts.
export function externalToolSchema(name: ToolName) {
  const schema = toolSchemas[name];
  if (!('approval_id' in schema.shape)) return schema;
  const { approval_id: _internal, ...shape } = schema.shape as Record<string, z.ZodType>;
  // Preserve refinements (for example source XOR edits) without advertising the
  // built-in client's authorization ticket in the public protocol.
  return z.object(shape).strict().refine(input => schema.safeParse(input).success, 'Invalid SAP operation arguments');
}

const connectionIdSchema = z.string().uuid();

const connection = { connection_id: connectionIdSchema.describe('Stable UUID returned by list_connections. Select the intended SAP system and Client; do not use the connection name here.'),
  timeout_ms: requestTimeoutSchema };

const adtUriSchema = z.string().min(1).max(2048).describe('Relative /sap/bc/adt/... URI returned by SAP discovery or a prior tool. No full URLs, query strings or fragments. Never invent source paths.');

const version = z.enum(['active', 'inactive']);

const limit = z.number().int().min(1).max(500).default(100);

const packageNameSchema = z.string().regex(/^[A-Za-z0-9_$/]+$/).max(128);

const transportTaskSchema = z.string().regex(/^[A-Za-z0-9]+$/).max(30).optional()
  .describe(("Required on each create or update_source call when SAP requires change recording, not merely because a " +
    "package is not $TMP. If omitted, the service queries SAP; confirmed local/no-recording packages need no " +
    "task. Unknown requirements block writing. Tasks are not remembered or inherited. Use " +
    "list_transport_requests or ask the user; never invent a task ID."));

const requestIdSchema = z.string().min(1).max(128).describe(("Unique ID for one intended write, scoped to this connection across all write tools. Identical ID and " +
  "arguments return a cached result only in this service process. Inspect SAP state before retrying " +
  "uncertain writes with a new ID."));
const approvalIdSchema = z.uuid().optional().describe('Single-use local approval for this exact controlled operation.');

export const toolSchemas = {
  get_atc_configuration: qualitySchemas.get_atc_configuration.extend(connection),
  run_atc: qualitySchemas.run_atc.extend({ ...connection, approval_id: approvalIdSchema }),
  get_atc_results: qualitySchemas.get_atc_results.extend(connection),
  run_unit_tests: qualitySchemas.run_unit_tests.extend({ ...connection, approval_id: approvalIdSchema }),
  list_source_versions: qualitySchemas.list_source_versions.extend(connection),
  compare_source_versions: qualitySchemas.compare_source_versions.extend(connection),
  get_ddic_definition: repositorySchemas.get_ddic_definition.safeExtend(connection),
  get_data_element: repositorySchemas.get_data_element.extend(connection),
  get_domain_values: repositorySchemas.get_domain_values.extend(connection),
  get_odata_service_binding: repositorySchemas.get_odata_service_binding.extend(connection),
  find_references: repositorySchemas.find_references.safeExtend(connection),
  find_definition: repositorySchemas.find_definition.safeExtend(connection),
  get_class_structure: repositorySchemas.get_class_structure.extend(connection),
  get_type_hierarchy: repositorySchemas.get_type_hierarchy.extend(connection),
  list_connections: z.object({}).strict(),
  get_capabilities: z.object(connection).strict(),
  search_enhancements: z.object({
    ...connection,
    query: z.string().trim().min(1).max(128).describe('Repository name pattern, e.g. Z* or *MATERIAL*. Use a narrow pattern where possible.'),
    type: z.enum(['all', ...enhancementTypes]).default('all').describe(("SMOD exits; CMOD projects; SXSD/SXCI classic BAdI definitions/implementations; ENHS/ENHO " +
      "spots/implementations; ENSC/ENHC composite spots/implementations. all queries every family.")),
    limit
  }).strict(),
  query_table: tableQuerySchema.extend(connection),
  query_sql: sqlQuerySchema.extend(connection),
  search_objects: z.object({
    ...connection,
    query: z.string().min(1).max(128),
    type: z.string().max(30).optional(),
    limit
  }).strict(),
  list_package_objects: z.object({
    ...connection,
    package_name: packageNameSchema,
    limit
  }).strict(),
  read_source: z.object({
    ...connection,
    object_uri: adtUriSchema,
    source_uri: adtUriSchema.optional(),
    version: version.default('active')
  }).strict(),
  create_program: z.object({
    ...connection,
    name: z.string().regex(/^[ZY][A-Z0-9_]{0,29}$/),
    program_kind: z.enum(['report', 'include', 'module_pool', 'subroutine_pool']).default('report'),
    description: z.string().min(1).max(60),
    package_name: packageNameSchema,
    transport_task: transportTaskSchema,
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict(),
  create_test_include: z.object({
    ...connection,
    object_uri: adtUriSchema.refine(uri => {
      const target = ooTarget(uri);
      return target?.type === 'CLAS/OC' && target.object === uri;
    }, 'Use the global class object URI returned by SAP'),
    version,
    expected_revision: z.string().regex(/^[a-f0-9]{64}$/).describe('Reviewed revision of the parent class main source.'),
    transport_task: transportTaskSchema,
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict(),
  create_oo_object: z.object({
    ...connection,
    oo_kind: z.enum(['class','interface']),
    name: z.string().regex(/^[ZY][A-Z0-9_]{0,29}$/),
    description: z.string().trim().min(1).max(60),
    package_name: packageNameSchema,
    transport_task: transportTaskSchema,
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict(),
  create_ddic_object: z.object({
    ...connection,
    ddic_kind: z.enum(['structure','table']),
    name: z.string().regex(/^[ZY][A-Z0-9_]{0,29}$/).describe('Z/Y name. At most 30 characters for a structure or 16 for a database table.'),
    description: z.string().trim().min(1).max(60),
    package_name: packageNameSchema,
    source: z.string().trim().min(1).max(128*1024).describe('Complete SAP Dictionary DDL for this exact object: DEFINE STRUCTURE or DEFINE TABLE.'),
    transport_task: transportTaskSchema,
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict(),
  create_function_group: z.object({
    ...connection,
    name: z.string().regex(/^[ZY][A-Z0-9_]{0,25}$/),
    description: z.string().min(1).max(60),
    package_name: packageNameSchema,
    transport_task: transportTaskSchema,
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict(),
  create_function_module: z.object({
    ...connection,
    name: z.string().regex(/^[ZY][A-Z0-9_]{0,29}$/),
    description: z.string().min(1).max(60),
    function_group_uri: adtUriSchema,
    transport_task: transportTaskSchema,
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict(),
  list_function_group_members: z.object({
    ...connection,
    function_group_uri: adtUriSchema,
    limit
  }).strict(),
  get_function_group: z.object({
    ...connection,
    function_group_uri: adtUriSchema
  }).strict(),
  update_source: z.object({
    ...connection,
    object_uri: adtUriSchema.optional(),
    source_uri: adtUriSchema.optional(),
    ...sourceUpdateFields,
    version: version.optional().describe('Version read to obtain expected_revision. Supplying inactive avoids reading active before verifying that inactive revision.'),
    expected_revision: z.string().regex(/^[a-f0-9]{64}$/).describe(("Exact revision from read_source for this source and connection. On conflict reread and merge; do not " +
      "substitute a new revision without reviewing the source.")),
    transport_task: transportTaskSchema,
    request_id: requestIdSchema,
    approval_id: z.uuid().optional().describe('Single-use local approval for this exact controlled source update.')
  }).strict()
    .refine(p => Boolean(p.object_uri || p.source_uri), { message: 'Provide object_uri or source_uri' })
    .refine(p => (p.source === undefined) !== (p.edits === undefined), { message: 'Provide exactly one of source or edits' }),
  syntax_check: z.object({
    ...connection,
    object_uri: adtUriSchema,
    version: version.default('inactive')
  }).strict(),
  activate_objects: z.object({
    ...connection,
    objects: z.array(z.object({
      object_uri: adtUriSchema,
      expected_revision: z.string().regex(/^[a-f0-9]{64}$/)
    }).strict()).min(1).max(20),
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict(),
  list_transport_requests: z.object({ ...connection,
    transport_number: z.string().regex(/^[A-Z0-9]{3}K[0-9]{6}$/).optional()
      .describe('Known request or task number. Reads its headers and parent/tasks directly, omitting object inventories. Omit to list all user transports.')
  }).strict(),
  create_transport_request: z.object({
    ...connection,
    object_uri: adtUriSchema.describe('Existing global class/interface or existing or intended Program, Include, function group or function module object URI, not source/main.'),
    package_name: packageNameSchema,
    description: z.string().trim().min(1).max(60),
    request_id: requestIdSchema,
    approval_id: approvalIdSchema
  }).strict()
};

const toolDescriptions: Record<ToolName, string> = {
  ...repositoryDescriptions,
  ...qualityDescriptions,
  list_connections: ("List configured SAP connections with Client, language, username, backend URL, write and table-data policies. Confirm " +
    "the intended system and Client before writing."),
  get_capabilities: 'Probe ADT discovery. A capability does not imply write authorization.',
  search_enhancements: ("Read-only repository name search across customer exits (SMOD), projects (CMOD), classic BAdIs " +
    "(SXSD/SXCI), enhancement spots and implementations (ENHS/ENHO/ENSC/ENHC). Use * wildcards; type defaults " +
    "to all. Returns categories, ADT URIs and coverage limitations. Implementation activation.status is " +
    "active, active_with_inactive_version, or unknown, based on matching ADT version metadata; definitions are " +
    "not_applicable. Inspect activation.probes for evidence and failures. These are repository versions: " +
    "runtime_enabled remains unknown; never infer BAdI switches, filters or CMOD project enablement from " +
    "active version availability. Empty results do not prove absence: ADT may not expose these types. New BAdI " +
    "elements and transaction associations are not enumerated."),
  query_table: ("Read table or supported DDIC/CDS entity data via DDIC Data Preview. Use table_name, optional fields and " +
    "AND-combined filters (eq/ne/gt/ge/lt/le/like). Values are strings; LIKE uses SQL % and _ wildcards. " +
    "Default limit 100, maximum 500. Returns column metadata and raw string rows, preserving leading zeros and " +
    "decimal precision. SAP controls entity support and permissions. Uses configured Client; no cross-client " +
    "override. Set pagination=true to page a DDIC table by primary key using SAP freestyle preview. Pass next_cursor as cursor with the same connection, table, fields and filters to fetch the next page. Stop when next_cursor is null. Basic queries use an empty preview body for older " +
    "systems; projection/filter support depends on SAP. Requires connection allow_table_data; does not require write_enabled."),
  query_sql: ("Run one read-only ABAP SQL SELECT through SAP freestyle Data Preview, subject to backend version and " +
    "permissions. Supports joins, aggregations and subqueries as accepted by SAP. No comments, statement " +
    "terminators, INTO, writes, client overrides or privileged access. Default limit 100, maximum 500; returns " +
    "raw string values and column metadata. Limit bounds returned rows, not backend scan cost. Uses configured " +
    "Client. For pagination set pagination=true and end the SELECT or inner join with ORDER BY on projected character or NUMC columns that uniquely identify each row. " +
    "No grouping, outer joins, explicit row limits or top-level OR filters in pagination mode. Pass next_cursor as cursor with identical SQL and connection. " +
    "Requires connection allow_table_data; does not require write_enabled. Query get_capabilities for discovery " +
    "advertisement; unadvertised is not proof of unavailability."),
  search_objects: 'Search SAP repository objects and return relative ADT object URIs.',
  list_package_objects: 'List package contents with a limit. Pagination is not supported in this release.',
  read_source: 'Read exact active or inactive source. For classes use class_includes from the main read, then pass the listed Include URI as object_uri. Keep the revision for a later update.',
  create_test_include: 'Create the missing ABAP Unit testclasses Include under the class lock. Read the parent class first, preferring inactive when present. Pass its object_uri, version and revision. If testclasses already exists, read that Include instead. No test code is written or activated. Follow next_action to read the generated Include before editing.',
  create_oo_object: 'Create a Z/Y global class or interface shell without activation. Read the returned inactive object before changing its generated source using update_source.',
  create_program: ("Create a Program or Include shell. program_kind: report (default), include, module_pool or " +
    "subroutine_pool. Subject to SAP support and permissions. Does not activate. Follow returned next_action " +
    "to read the source URI and revision discovered by SAP; do not construct source paths. Do not blindly " +
    "retry unknown results."),
  create_ddic_object: 'Create a customer DDIC structure or transparent database table and verify its complete Dictionary DDL in the inactive version. Use an ADT backend that supports source-based DDIC creation. Save does not activate the object or configure separate technical table settings. Activate separately using the returned inactive revision. If creation was dispatched but not fully verified, inspect SAP before retrying.',
  create_function_group: ("Create a function group (FUGR/F) shell in a package. Does not activate. Follow next_action to obtain its " +
    "snapshot; groups have no main source."),
  create_function_module: ("Create an empty function module (FUGR/FF) in an existing function group, under its group lock. Interface " +
    "parameters are not configured. Does not activate. Follow next_action to read the source URI and revision " +
    "discovered by SAP; do not construct source paths."),
  list_function_group_members: 'List function modules and Includes of a function group, excluding category nodes.',
  get_function_group: ("Snapshot function group members and source revisions for group activation. Pass the returned revision to " +
    "activate_objects for the group. Rejects groups exceeding 500 members."),
  update_source: ("Save main source for existing global classes (CLAS/OC) and interfaces (INTF/OI), Program, Include, function module, group Include or Z/Y Dictionary structure or transparent table with the expected revision. For class local definitions, implementations, macros and testclasses, pass the discovered Include URI as object_uri. Use the main source for global methods and interfaces. A Dictionary edit must preserve the name and kind. For small changes prefer edits:[{old_text,new_text}] over resending the full source. Each original fragment must match once; all edits target the original, non-overlapping source. Provide source OR edits. Include version from read_source to avoid unnecessary active reads. Edits return compact metadata by default; include_source:true requests full saved source. Full-source calls preserve their existing response by default. Does not " +
    "activate. Inspect source_save even on errors: saved=true means SAP accepted the save, not that content " +
    "verification passed; unknown requires reading backend state. Read inactive before retrying VERIFY_FAILED, " +
    "and do not use its revision to blindly overwrite. Function modules use their own lock and ADT " +
    "source-based declarations: TABLES T_RETURN TYPE BAPIRET2 OPTIONAL, not legacy STRUCTURE or Local " +
    "Interface comments. EXCEPTIONS lists names only, e.g. INVALID_INPUT., never INVALID_INPUT = 1 (that is " +
    "CALL FUNCTION syntax). End the definition with a period. Definition comments may be lost; implementation " +
    "comments must not start with reserved prefixes *\" or *\"---. SAP may normalize the definition."),
  syntax_check: 'Check the requested version and return backend diagnostics.',
  activate_objects: ("Jointly activate a reviewed set of up to 20 source objects, Z/Y Dictionary objects with a verified inactive version, or function groups. Save ALL dependent changes first, then supply each inactive revision " +
    "or the group revision from get_function_group. Class activation affects the whole class. Select all changed class sources separately with their inactive revisions. All targets are version-checked before any activation is sent. Groups expand to their inactive members and container in the same request. " +
    "Do not list both a group and its members. No automatic dependency discovery, scope expansion, sequential fallback or rollback. " +
    "If SAP requests a preaudit confirmation, at most one second phase is sent after validating its scope. " +
    "May partially succeed; inspect per-object results/member_results even on error. Verification is passed, not_activated, mismatch or unknown. " +
    "Read current versions before retrying; errors never automatically replay activation."),
  list_transport_requests: ("List the configured SAP user transport requests and tasks. Supply transport_number for a direct header-only query of a known request/task, avoiding the full list. Use this to find an existing modifiable task " +
    "when SAP requires change recording; package names alone do not establish that requirement. Confirm the " +
    "intended task with the user if ambiguous. Does not create or release requests or select a default task."),
  create_transport_request: ("Create a new workbench development transport request for an existing or intended supported ABAP object " +
    "and target package. Requires write_enabled and request_id. Query existing requests first and confirm that " +
    "the user wants a NEW request. SAP CTS preflight must require recording. Returns the SAP number and " +
    "verified parent request and current-user tasks separately; never assume the returned number is a task. " +
    "Does not create a program, select a default task, release transports or support arbitrary Customizing " +
    "requests. On unknown outcome or TRANSPORT_VERIFY_FAILED query list_transport_requests before any retry; " +
    "do not blindly create duplicates.")
};

export type ToolName = keyof typeof toolSchemas;

export function toolDescription(name: ToolName): string {
  let description = toolDescriptions[name];
  if (name === 'update_source') {
    description = ("Provide object_uri or the source_uri returned by read_source (both must match if supplied). The selected " +
      "source URI is discovered under lock; expected_revision from read_source is still required. Supported " +
      "function definitions permit token-equivalent formatting only; see source_save.normalization_applied, " +
      "difference and warnings for definition comment changes. Unknown grammar falls back to strict " +
      "verification; implementation comparison is unchanged. ") + toolDescriptions[name];
  }
  if (name === 'create_function_module' || name === 'update_source') {
    description += ' ' + functionModuleSyntaxHelp;
  }
  else if (name === 'read_source') {
    description += (" If inactive returns VERSION_UNAVAILABLE, follow error.details.next_action to explicitly read active and " +
      "obtain its revision. This is not proof of activation; no silent version fallback occurs.");
  }
  if (['create_program', 'create_oo_object', 'create_test_include', 'create_ddic_object', 'create_function_group', 'create_function_module', 'update_source'].includes(name)) {
    description += (" transport_task is required on each call when SAP requires change recording, including update_source of " +
      "existing objects. A task supplied earlier is NOT remembered or inherited. If omitted outside $TMP, the " +
      "service performs a read-only SAP CTS check before locking or writing: required returns " +
      "TRANSPORT_REQUIRED; confirmed no-recording permits omission; failed or ambiguous checks return " +
      "TRANSPORT_CHECK_UNAVAILABLE without writing. Package names alone do not determine transportability. Use " +
      "list_transport_requests or ask the user for a modifiable task; never guess a task or confuse it with its " +
      "parent request. SAP makes final task/ownership validation.");
  }
  return description;
}
