import { resolveTestDbUrl } from "./support/test-db";

// Runs before each test file loads .env.local: dotenv never overrides a key that is already set (even to ""), so the DB
// suites see TEST_DATABASE_URL or nothing — never the live DATABASE_URL. (vitest.config.ts prints why when skipped.)
const { url } = resolveTestDbUrl();
process.env.DATABASE_URL = url;
process.env.DATABASE_DIRECT_URL = url;
