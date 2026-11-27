-- AlterTable
ALTER TABLE "SuperAdmin" ADD COLUMN "totpBackupCodes" TEXT;
ALTER TABLE "SuperAdmin" ADD COLUMN "totpEnabledAt" DATETIME;
ALTER TABLE "SuperAdmin" ADD COLUMN "totpLastStep" INTEGER;
ALTER TABLE "SuperAdmin" ADD COLUMN "totpPendingEnc" TEXT;
ALTER TABLE "SuperAdmin" ADD COLUMN "totpSecretEnc" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN "totpBackupCodes" TEXT;
ALTER TABLE "User" ADD COLUMN "totpEnabledAt" DATETIME;
ALTER TABLE "User" ADD COLUMN "totpLastStep" INTEGER;
ALTER TABLE "User" ADD COLUMN "totpPendingEnc" TEXT;
ALTER TABLE "User" ADD COLUMN "totpSecretEnc" TEXT;

