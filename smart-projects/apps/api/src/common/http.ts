import {
  ArgumentsHost, BadRequestException, Catch, ExceptionFilter, HttpException, HttpStatus, Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { z, ZodError, ZodType } from 'zod';

/** Validates input with a zod schema; returns the parsed value or throws 400 with field issues. */
export function parse<T extends ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new ZodError(r.error.issues);
  return r.data;
}

/** OpenAPI body description generated from the same zod schema used for validation. */
export const jsonSchema = (schema: ZodType) => z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;

export const uuid = z.uuid();

// PostgreSQL error codes → HTTP. Messages from the database are only exposed for
// checks we raise deliberately (RAISE EXCEPTION ... in migrations), never raw SQL details.
const PG_MAP: Record<string, [number, string]> = {
  '23505': [HttpStatus.CONFLICT, 'duplicate'],
  '23503': [HttpStatus.CONFLICT, 'referenced_or_missing'],
  '23514': [HttpStatus.UNPROCESSABLE_ENTITY, 'constraint_violation'],
  '23502': [HttpStatus.BAD_REQUEST, 'missing_field'],
  '22P02': [HttpStatus.BAD_REQUEST, 'invalid_input'],
  '42501': [HttpStatus.FORBIDDEN, 'forbidden'],
};

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('Error');

  catch(err: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (err instanceof ZodError) {
      return res.status(400).json({
        error: 'validation_failed',
        issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code })),
      });
    }
    if (err instanceof HttpException) {
      const body = err.getResponse();
      return res.status(err.getStatus()).json(typeof body === 'string' ? { error: body } : body);
    }
    if (typeof err?.code === 'string' && PG_MAP[err.code]) {
      const [status, error] = PG_MAP[err.code];
      const deliberate = err.code === '42501' || (err.code === '23514' && !err.constraint);
      return res.status(status).json({ error, ...(deliberate ? { message: err.message } : {}), constraint: err.constraint });
    }
    if (err?.code === 'P0001' && /^plan_limit:/.test(err.message)) {
      const [, limit, max] = err.message.split(':');
      return res.status(402).json({ error: 'plan_limit_reached', limit, max: Number(max) });
    }
    if (err?.code === 'P0001') return res.status(422).json({ error: 'rejected', message: err.message });
    this.log.error(err?.stack ?? String(err));
    return res.status(500).json({ error: 'internal_error' });
  }
}

export const badRequest = (error: string, message?: string) => new BadRequestException({ error, message });
