import { randomBytes } from 'node:crypto';

// A fresh random session-signing key for each test run, so no usable
// JWT_SECRET value is ever written into the repository.
process.env.TEST_JWT_SECRET ??= randomBytes(32).toString('hex');
