import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

/** Shared Prisma client for all bot commands. */
export const prisma = new PrismaClient();
