// Registration annotations and server-side write protection must use the same list.

export const writeTools = new Set([
  'run_atc',
  'run_unit_tests',
  'create_program',
  'create_oo_object',
  'create_test_include',
  'create_ddic_object',
  'create_function_group',
  'create_function_module',
  'create_transport_request',
  'update_source',
  'activate_objects'
]);

export const tableDataToolNames = ['query_table', 'query_sql'] as const;
export const tableDataTools = new Set<string>(tableDataToolNames);
