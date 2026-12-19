import { AppError } from './errors.js';

// Keep native command lines, environment values and file contents private.
export function localPermissionError(error: unknown, stage: string, executable?: string): unknown {
  if (error instanceof AppError) return error;
  const native = error as NodeJS.ErrnoException | undefined;
  if (!native || !['EPERM', 'EACCES'].includes(native.code ?? '')) return error;
  const syscall = typeof native.syscall === 'string' && /^[a-zA-Z0-9_. -]{1,80}$/.test(native.syscall)
    ? native.syscall : undefined;
  return new AppError(native.code!, 'Local permission check failed. Inspect the failing stage and the AI client execution permissions.', {
    stage, syscall, executable,
    guidance: 'Compare this command in the AI client and Windows PowerShell under the same Windows account and configuration directory. Check client sandbox restrictions, file permissions and security software events.'
  });
}
