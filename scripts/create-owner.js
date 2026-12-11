require('dotenv').config();

const { pool } = require('../database');
const { createOwnerAccount } = require('../owner-account');

async function main() {
  const args = process.argv.slice(2);
  const [rawEmail, username, suppliedPassword] = args;
  if (args.length < 2 || args.length > 3) {
    throw new Error('Usage: npm run owner:add -- <email> <MinecraftUsername> [password]');
  }
  const account = await createOwnerAccount(rawEmail, username, suppliedPassword);
  console.log(`Owner account ready: ${account.email} (${account.username})`);
  if (account.temporaryPassword) {
    console.log(`Temporary password (shown once): ${account.temporaryPassword}`);
    console.log('Save it securely. Use owner:add again with a new password to reset it later.');
  } else if (account.passwordWasSet) {
    console.log('The supplied password was set for this owner account.');
  } else {
    console.log('Existing password retained.');
  }
}

main()
  .catch((error) => {
    console.error(`Could not create owner account: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
