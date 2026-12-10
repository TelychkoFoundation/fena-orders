/**
 * Manual resend of outbox events that ran out of retries.
 *   npm run outbox:retry -w apps/api -- <eventId>      one event
 *   npm run outbox:retry -w apps/api -- --all-failed   every failed event
 * The relay picks them up again within a second.
 */
import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../src/generated/prisma/client';

async function main() {
  const arg = process.argv[2];
  if (!arg) {
    console.error('Usage: outbox:retry <eventId> | --all-failed');
    process.exit(1);
  }
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }) });
  try {
    const { count } = await prisma.outboxEvent.updateMany({
      where: { status: 'failed', ...(arg === '--all-failed' ? {} : { id: arg }) },
      data: { status: 'pending', attempts: 0, lastError: null, publishedAt: null, processedAt: null },
    });
    console.log(`Re-queued ${count} failed event(s).`);
  } finally {
    await prisma.$disconnect();
  }
}

void main();
