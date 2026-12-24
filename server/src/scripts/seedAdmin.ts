import bcrypt from 'bcryptjs';
import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { getEnv } from '../config/env.js';
import { UserModel } from '../models/User.js';

/**
 * Secure admin provisioning script.
 * Public signup NEVER allows setting role='admin'.
 * Run explicitly with: npm run seed:admin
 */
async function seedAdmin() {
  const env = getEnv();
  if (!env.mongodbUri) {
    throw new Error('MONGODB_URI is required to provision admin account.');
  }
  if (!env.adminEmail || !env.adminPassword) {
    throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD must be set in .env before running seed:admin.');
  }
  if (env.adminPassword.length < 8) {
    throw new Error('ADMIN_PASSWORD must be at least 8 characters long.');
  }

  await connectDatabase(env.mongodbUri);

  const passwordHash = await bcrypt.hash(env.adminPassword, 10);
  const user = await UserModel.findOneAndUpdate(
    { email: env.adminEmail },
    {
      $set: {
        name: env.adminName,
        email: env.adminEmail,
        passwordHash,
        role: 'admin'
      }
    },
    { upsert: true, new: true }
  );

  console.log(`[SeedAdmin] Provisioned admin account: ${user.email} (role=${user.role})`);

  // Optionally provision demo fan account if configured
  if (env.demoFanEmail && env.demoFanPassword && env.demoFanPassword.length >= 8) {
    const fanHash = await bcrypt.hash(env.demoFanPassword, 10);
    const fan = await UserModel.findOneAndUpdate(
      { email: env.demoFanEmail },
      {
        $set: {
          name: env.demoFanName,
          email: env.demoFanEmail,
          passwordHash: fanHash,
          role: 'fan'
        }
      },
      { upsert: true, new: true }
    );
    console.log(`[SeedAdmin] Provisioned demo fan account: ${fan.email} (role=${fan.role})`);
  }

  await disconnectDatabase();
}

seedAdmin().catch((err) => {
  console.error('[SeedAdmin] Failed:', err.message);
  process.exit(1);
});
