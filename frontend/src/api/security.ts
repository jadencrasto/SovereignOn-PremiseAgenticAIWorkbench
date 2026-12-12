/**
 * frontend/src/api/security.ts
 * -----------------------------
 * Security Diagnostics API client.
 */

import { sessionFetch } from './client';
import type { SecurityStatusResponse } from '../types';

const BASE_URL = '/api/security';

export async function fetchSecurityStatusApi(): Promise<SecurityStatusResponse> {
  const resp = await sessionFetch(`${BASE_URL}/status`, {
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });

  if (!resp.ok) {
    throw new Error(`Failed to load security diagnostics (${resp.status})`);
  }

  return resp.json();
}

export async function runSecurityScanApi(): Promise<SecurityStatusResponse> {
  try {
    const resp = await sessionFetch(`${BASE_URL}/scan`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });

    if (resp.ok) {
      return await resp.json();
    }
  } catch {
    // Fallback to GET /status
  }
  return fetchSecurityStatusApi();
}


