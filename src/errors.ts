export interface PortfolioApiErrorOptions {
  status?: number;
  endpoint?: string;
  details?: unknown;
  cause?: unknown;
}

/**
 * Error raised for any failed call to the Portfolio API or its storage layer.
 * The message is written to be safe and actionable for an AI agent.
 */
export class PortfolioApiError extends Error {
  readonly status?: number;
  readonly endpoint?: string;
  readonly details?: unknown;

  constructor(message: string, options: PortfolioApiErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'PortfolioApiError';
    this.status = options.status;
    this.endpoint = options.endpoint;
    this.details = options.details;
  }
}

/** Turns an unknown thrown value into a readable message. */
export function describeError(error: unknown): string {
  if (error instanceof PortfolioApiError) {
    const suffix: string[] = [];
    if (error.status !== undefined) suffix.push(`HTTP ${error.status}`);
    if (error.endpoint) suffix.push(error.endpoint);
    return suffix.length > 0 ? `${error.message} (${suffix.join(' · ')})` : error.message;
  }
  if (error instanceof Error) return error.message;
  return String(error);
}
