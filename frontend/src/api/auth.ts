/**
 * frontend/src/api/auth.ts
 * -------------------------
 * Authentication and user management API client.
 */

import type { User } from '../types';
import { sessionFetch } from './client';

const BASE_URL = '/api/auth';

export async function loginApi(username: string, password: string): Promise<{ token: string; user: User }> {
  const resp = await fetch(`${BASE_URL}/login`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({ username, password }),
  });

  if (!resp.ok) {
    const errorData = await resp.json().catch(() => ({ detail: 'Authentication failed' }));
    throw new Error(errorData.detail || `Login error (${resp.status})`);
  }

  return resp.json();
}

export async function logoutApi(): Promise<void> {
  const response = await fetch(`${BASE_URL}/logout`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
    },
  });
  if (!response.ok) throw new Error('Sign out could not be confirmed. The server session may still be active.');
}

export async function getMeApi(): Promise<User> {
  const resp = await fetch(`${BASE_URL}/me`, {
    credentials: 'include',
    headers: {
      'X-Requested-With': 'XMLHttpRequest',
    },
  });

  if (!resp.ok) {
    throw new Error(`Unauthorized (${resp.status})`);
  }

  return resp.json();
}

export async function changePasswordApi(currentPassword: string, newPassword: string): Promise<{ message: string }> {
  const resp = await sessionFetch(`${BASE_URL}/change-password`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: JSON.stringify({
      current_password: currentPassword,
      new_password: newPassword,
    }),
  }, true);

  if (!resp.ok) {
    if (resp.status === 401) throw new Error('Your session ended. Sign in again.');
    if (resp.status === 400) throw new Error('Current password verification failed.');
    if (resp.status === 422) throw new Error('Enter a valid current and new password.');
    throw new Error('Password change is unavailable. Try again.');
  }

  return resp.json();
}

export async function listUsersApi(): Promise<User[]> {
  const resp = await sessionFetch(`${BASE_URL}/users`, {
    credentials: 'include',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });
  if (!resp.ok) {
    throw new Error('Failed to list users');
  }
  return resp.json();
}
