import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const email = (process.env.SEED_ADMIN_EMAIL || '').trim().toLowerCase();
  const password = (process.env.SEED_ADMIN_PASSWORD || '').trim();
  const fullName = (process.env.SEED_ADMIN_NAME || 'System Administrator').trim();
  const employeeOrRollId = (process.env.SEED_ADMIN_ID || 'ADMIN-001').trim();

  if (!email || !password) {
    console.log('No SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD provided. Skipping demo seed.');
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const admin = await prisma.user.upsert({
    where: { email },
    update: { role: 'ADMIN', isActive: true },
    create: {
      email,
      passwordHash,
      fullName,
      employeeOrRollId,
      role: 'ADMIN',
      isActive: true,
    },
  });

  console.log(`Provisioned Admin account: ${admin.email} (${admin.employeeOrRollId})`);
}

main()
  .catch((e) => {
    console.error('Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
