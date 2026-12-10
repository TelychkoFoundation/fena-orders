import { z } from 'zod';
import { DomainError } from './errors';

/** Parses untrusted input; failures become a 400 VALIDATION_ERROR with field paths. */
export function parse<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new DomainError('VALIDATION_ERROR', 'Request validation failed', {
      issues: result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }
  return result.data;
}

/** Email as typed by a user: surrounding whitespace is ignored before validation. */
export const EmailSchema = z.string().trim().pipe(z.email()).pipe(z.string().max(320));
