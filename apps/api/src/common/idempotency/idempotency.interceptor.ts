import { createHash } from 'node:crypto';
import { CallHandler, ExecutionContext, HttpStatus, Injectable, Logger, NestInterceptor, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import type { Request, Response } from 'express';
import { catchError, concatMap, from, of, throwError, type Observable } from 'rxjs';
import { DomainError } from '../errors';
import { PrismaService } from '../../prisma/prisma.service';

const IDEMPOTENT = 'idempotent';
const STALE_AFTER_SECONDS = 60;

/** Marks a write endpoint as accepting the `Idempotency-Key` header. */
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);

/**
 * Idempotency-Key support backed by Postgres (shared by all API instances).
 *
 * - First request with a key claims it (`INSERT … ON CONFLICT DO NOTHING`), runs, stores the response.
 * - Same key + same body: the stored response is replayed, the handler does not run again.
 * - Same key + different body: 422. Same key while the first request is still running: 409.
 * - If the handler fails, the key is released so the client can retry. A key stuck in progress
 *   (crash mid-request) is taken over after 60 seconds. Business rules
 *   (e.g. conditional status updates) still guarantee the operation itself is not applied twice.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    if (!this.reflector.get<boolean>(IDEMPOTENT, context.getHandler())) return next.handle();

    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const key = req.header('idempotency-key');
    if (key === undefined) return next.handle();
    if (key.length < 1 || key.length > 255) {
      throw new DomainError('VALIDATION_ERROR', 'Idempotency-Key must be 1-255 characters');
    }

    // Scope includes the path, so the same key on different orders does not collide.
    const scope = `${req.method} ${req.path}`;
    const requestHash = createHash('sha256').update(JSON.stringify(req.body ?? null)).digest('hex');
    const where = { scope_key: { scope, key } };

    const claimed = await this.prisma.$executeRaw`
      INSERT INTO idempotency_keys (scope, key, request_hash, status, created_at)
      VALUES (${scope}, ${key}, ${requestHash}, 'in_progress', now())
      ON CONFLICT DO NOTHING`;

    // A key left in progress by a crashed request is taken over after a timeout,
    // otherwise the client would get 409 until the daily purge.
    const reclaimed =
      claimed === 0 &&
      (await this.prisma.$executeRaw`
        UPDATE idempotency_keys SET created_at = now()
         WHERE scope = ${scope} AND key = ${key} AND request_hash = ${requestHash}
           AND status = 'in_progress' AND created_at < now() - make_interval(secs => ${STALE_AFTER_SECONDS})`) === 1;

    if (claimed === 0 && !reclaimed) {
      const existing = await this.prisma.idempotencyKey.findUnique({ where });
      if (existing && existing.requestHash !== requestHash) {
        throw new DomainError('IDEMPOTENCY_KEY_MISMATCH', 'Idempotency-Key was already used with a different request');
      }
      if (!existing || existing.status === 'in_progress') {
        throw new DomainError('IDEMPOTENCY_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed');
      }
      res.status(existing.responseStatus ?? HttpStatus.OK);
      res.setHeader('Idempotent-Replayed', 'true');
      return of(existing.responseBody);
    }

    // Nest applies @HttpCode after interceptors run, so read it from metadata.
    const status =
      this.reflector.get<number>(HTTP_CODE_METADATA, context.getHandler()) ??
      (req.method === 'POST' ? HttpStatus.CREATED : HttpStatus.OK);

    return next.handle().pipe(
      concatMap((body) =>
        from(
          this.prisma.idempotencyKey.update({
            where,
            data: { status: 'completed', responseStatus: status, responseBody: toJson(body) },
          }),
        ).pipe(concatMap(() => of(body))),
      ),
      catchError((err: unknown) =>
        from(
          this.prisma.idempotencyKey.delete({ where }).catch((e: Error) => {
            this.logger.warn(`Failed to release idempotency key ${scope} ${key}: ${e.message}`);
          }),
        ).pipe(concatMap(() => throwError(() => err))),
      ),
    );
  }
}

/** Store exactly what the client received (Dates become ISO strings). */
const toJson = (body: unknown) => JSON.parse(JSON.stringify(body ?? null));
