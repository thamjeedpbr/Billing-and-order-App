// Node-side env loader for scripts and drizzle-kit: .env.local overrides .env (Next.js does this itself at runtime).
import { config } from "dotenv";
config({ path: [".env.local", ".env"] });
