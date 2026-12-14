export type ApiErrorKind =
  | 'invalid_request'
  | 'not_found'
  | 'server'
  | 'unavailable'
  | 'network'
  | 'invalid_response'
  | 'cancelled';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly kind: ApiErrorKind,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getErrorMessage(body: unknown): string | undefined {
  if (!isRecord(body) || !isRecord(body.error)) {
    return undefined;
  }

  const { message } = body.error;
  return typeof message === 'string' && message.trim() !== ''
    ? message
    : undefined;
}

export async function getJson(path: string, signal?: AbortSignal): Promise<unknown> {
  const configuredBase = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? '';
  const requestPath = `${configuredBase}/api${path}`;
  const url =
    configuredBase || typeof window === 'undefined'
      ? requestPath
      : new URL(requestPath, window.location.origin).toString();

  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (error: unknown) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new ApiError('The request was cancelled.', 'cancelled');
    }
    throw new ApiError(
      'Unable to connect to the event service. Check your connection and try again.',
      'network',
    );
  }

  if (!response.ok) {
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
    if (response.status === 404) {
      throw new ApiError(message ?? 'The requested event could not be found.', 'not_found', 404);
    }
    if (response.status === 503) {
      throw new ApiError(
        'The event service is temporarily unavailable. Please try again.',
        'unavailable',
        503,
      );
    }
    throw new ApiError(
      'The event service encountered an error. Please try again.',
      'server',
      response.status,
    );
  }

  try {
    return await response.json();
  } catch (error: unknown) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw new ApiError('The request was cancelled.', 'cancelled');
    }
    throw new ApiError(
      'The event service returned an unreadable response.',
      'invalid_response',
      response.status,
    );
  }
}
