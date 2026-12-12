import { apiRequest } from './client';
import type { ToolInfo, ToolsListResponse } from '../types';

export function objectRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

const optionalText = (value: unknown) => typeof value === 'string' && value.trim() ? value : undefined;
const optionalFlag = (value: unknown) => typeof value === 'boolean' ? value : undefined;

function parseTool(value: unknown): ToolInfo {
  const tool = objectRecord(value);
  if (!tool || typeof tool.name !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/.test(tool.name)) {
    throw new Error('Invalid tool inventory');
  }
  const { risk_level: risk, availability } = tool;
  return {
    name: tool.name,
    description: optionalText(tool.description),
    category: optionalText(tool.category),
    input_schema: objectRecord(tool.input_schema),
    read_only: optionalFlag(tool.read_only),
    requires_confirmation: optionalFlag(tool.requires_confirmation),
    requires_approval: optionalFlag(tool.requires_approval),
    enabled: optionalFlag(tool.enabled),
    risk_level: risk === 'low' || risk === 'medium' || risk === 'high' ? risk : undefined,
    availability: availability === 'blocked' || availability === 'disabled' || availability === 'unknown' ? availability : undefined,
    availability_reason: optionalText(tool.availability_reason),
  };
}

export async function fetchTools(signal?: AbortSignal): Promise<ToolsListResponse> {
  const timeout = AbortSignal.timeout(10_000);
  const data = objectRecord(await apiRequest<unknown>('/api/tools', {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store',
  }));
  if (!Array.isArray(data?.tools) || data.total !== data.tools.length) throw new Error('Invalid tool inventory');
  const tools = data.tools.map(parseTool);
  if (new Set(tools.map(tool => tool.name)).size !== tools.length) throw new Error('Invalid tool inventory');
  return { tools, total: tools.length };
}
