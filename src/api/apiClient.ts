export type ApiErrorKind =
  | 'invalid_request'
  | 'conflict'
  | 'not_found'
  | 'server'
  | 'unavailable'
  | 'network'
  | 'invalid_response'
  | 'unauthorized'
  | 'forbidden'
  | 'cancelled';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly kind: ApiErrorKind,
    readonly status?: number,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getErrorMessage(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body.error)) return undefined;
  const { message } = body.error;
  return typeof message === 'string' && message.trim() !== '' ? message : undefined;
}

async function requestJson(
  path: string,
  init: RequestInit = {},
  allowNoContent = false,
): Promise<unknown> {
  const configuredBase = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? '';
  const requestPath = `${configuredBase}/api${path}`;
  const url =
    configuredBase || typeof window === 'undefined'
      ? requestPath
      : new URL(requestPath, window.location.origin).toString();
  const signal = init.signal;

  let response: Response;
  try {
    response = await fetch(url, { ...init, credentials: 'include' });
  } catch (error: unknown) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new ApiError('The request was cancelled.', 'cancelled');
    }
    throw new ApiError(
      'Unable to connect to the service. Check your connection and try again.',
      'network',
    );
  }

  if (!response.ok) {
    const requestIdHeader = response.headers.get('X-Request-ID');
    const supportRequestId =
      requestIdHeader !== null && /^req-[0-9a-f-]{36}$/i.test(requestIdHeader)
        ? requestIdHeader
        : undefined;
    if (
      response.status === 401 &&
      !path.startsWith('/auth/login') &&
      !path.startsWith('/auth/register') &&
      !path.startsWith('/auth/me') &&
      typeof window !== 'undefined'
    ) {
      window.dispatchEvent(new Event('auth:unauthorized'));
    }

    if (response.status >= 500) {
      if (response.status === 503) {
        throw new ApiError(
          'The service is temporarily unavailable. Please try again.',
          'unavailable',
          503,
          supportRequestId,
        );
      }
      throw new ApiError(
        'The service encountered an error. Please try again.',
        'server',
        response.status,
        supportRequestId,
      );
    }

    let responseBody: unknown;
    try {
      responseBody = await response.json();
    } catch {
      responseBody = undefined;
    }
    const message = getErrorMessage(responseBody);
    if (response.status === 400) {
      throw new ApiError(message ?? 'The request contains invalid information.', 'invalid_request', 400);
    }
    if (response.status === 401) {
      throw new ApiError(message ?? 'Authentication is required.', 'unauthorized', 401);
    }
    if (response.status === 404) {
      throw new ApiError(message ?? 'The requested resource could not be found.', 'not_found', 404);
    }
    if (response.status === 403) {
      throw new ApiError(message ?? 'You do not have permission to perform this action.', 'forbidden', 403);
    }
    if (response.status === 409) {
      throw new ApiError(message ?? 'The request conflicts with an existing resource.', 'conflict', 409);
    }
    throw new ApiError(
      'The service encountered an error. Please try again.',
      'server',
      response.status,
      supportRequestId,
    );
  }

  if (allowNoContent && response.status === 204) return undefined;

  try {
    return await response.json();
  } catch (error: unknown) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new ApiError('The request was cancelled.', 'cancelled');
    }
    throw new ApiError(
      'The service returned an unreadable response.',
      'invalid_response',
      response.status,
    );
  }
}

export function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  return requestJson(path, { method: 'GET', signal });
}

export function postJson(
  path: string,
  body?: unknown,
  headers: HeadersInit = {},
): Promise<unknown> {
  return requestJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function patchJson(path: string, body: unknown): Promise<unknown> {
  return requestJson(path, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function putJson(path: string): Promise<unknown> {
  return requestJson(path, { method: 'PUT' });
}

export function deleteJson(path: string): Promise<unknown> {
  return requestJson(path, { method: 'DELETE' });
}

export function postNoContent(path: string): Promise<void> {
  return requestJson(
    path,
    { method: 'POST', headers: { 'Content-Type': 'application/json' } },
    true,
  ).then(() => undefined);
}
