import { ApiError, getJson, postJson, postNoContent } from './apiClient';
import type { User } from '../types/user';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseUser(value: unknown): User {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !['id', 'email', 'displayName', 'createdAt'].includes(key)) ||
    typeof value.id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.id) ||
    typeof value.email !== 'string' ||
    typeof value.displayName !== 'string' ||
    typeof value.createdAt !== 'string' ||
    Number.isNaN(Date.parse(value.createdAt))
  ) {
    throw new ApiError('The authentication service returned an invalid response.', 'invalid_response');
  }
  return {
    id: value.id,
    email: value.email,
    displayName: value.displayName,
    createdAt: value.createdAt,
  };
}

function parseUserEnvelope(value: unknown): User {
  if (!isRecord(value) || !('data' in value)) {
    throw new ApiError('The authentication service returned an invalid response.', 'invalid_response');
  }
  return parseUser(value.data);
}

export interface RegistrationInput {
  email: string;
  displayName: string;
  password: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export async function register(input: RegistrationInput): Promise<User> {
  return parseUserEnvelope(await postJson('/auth/register', input));
}

export async function login(input: LoginInput): Promise<User> {
  return parseUserEnvelope(await postJson('/auth/login', input));
}

export async function getCurrentUser(signal?: AbortSignal): Promise<User> {
  return parseUserEnvelope(await getJson('/auth/me', signal));
}

export function logout(): Promise<void> {
  return postNoContent('/auth/logout');
}
