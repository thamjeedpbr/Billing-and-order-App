import "../src/lib/env/load";
import { createInterface } from "node:readline";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, ne } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import * as schema from "../src/lib/db/schema";
import { seedPermissionRegistry } from "../src/lib/services/provision";

/**
 * Make a login the platform's super admin (docs/19 §9), on the control database: the permission registry is brought up
 * to date, and nothing else (no demo business, unlike `db:seed`). A login of its own, in no business, is best.
 *
 *   pnpm db:superadmin --email you@example.com [--name "Thamjeed"] [--username superadmin] [--revoke-others]
 *       creates the login when there is none for that email (Supabase Auth, auto-confirmed; the password is asked
 *       twice, hidden — never on the command line or in shell history), then makes it super admin.
 *       --revoke-others: afterwards no other user is super admin (their own business and data stay as they are).
 *   pnpm db:superadmin <supabase auth user id>     an existing login, by id
 *
 * Needs DATABASE_DIRECT_URL (or DATABASE_URL), and for a new login NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.
 */
const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };

function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {}; // echo nothing
    rl.question("", (answer) => { rl.close(); process.stdout.write("\n"); resolve(answer); });
  });
}

async function newPassword(): Promise<string> {
  const p1 = await askHidden("Password for the new login (min 10 characters): ");
  if (p1.length < 10) throw new Error("Password too short — at least 10 characters");
  if ((await askHidden("Same password again: ")) !== p1) throw new Error("The two passwords don't match");
  return p1;
}

async function main() {
  const email = opt("email")?.trim().toLowerCase();
  const idArg = args[0] && !args[0].startsWith("--") ? args[0] : process.env.SEED_SUPER_ADMIN_AUTH_USER_ID;
  if (email ? !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) : !idArg || !/^[0-9a-f-]{36}$/i.test(idArg)) {
    throw new Error('Usage: pnpm db:superadmin --email you@example.com [--name "First name"] [--revoke-others]  |  pnpm db:superadmin <auth user id>');
  }
  const client = postgres(process.env.DATABASE_DIRECT_URL ?? process.env.DATABASE_URL!, { prepare: false, max: 1, onnotice: () => {} });
  const db = drizzle(client, { schema, casing: "snake_case" });
  try {
    let authId = idArg;
    if (email) {
      const [found] = await client<{ id: string }[]>`select id::text from auth.users where lower(email) = ${email} limit 1`;
      if (found) {
        authId = found.id;
        console.log(`Login ${email} already exists — its password is left as it is`);
      } else {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed to create a login");
        const password = await newPassword();
        const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
        const { data, error } = await sb.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { username: opt("username") ?? "superadmin" } });
        if (error) throw new Error(`Couldn't create the login: ${error.message}`);
        authId = data.user.id;
        console.log(`Login ${email} created`);
      }
    }

    await seedPermissionRegistry(db as never);
    const u = await db.query.users.findFirst({ where: eq(schema.users.authUserId, authId!) });
    if (!u) {
      await db.insert(schema.users).values({ authUserId: authId!, businessId: null, username: opt("username") ?? "superadmin", email: email ?? null, firstName: opt("name") ?? "Super admin", isSuperAdmin: true });
      console.log("Super admin created");
    } else {
      if (!u.isSuperAdmin) await db.update(schema.users).set({ isSuperAdmin: true }).where(eq(schema.users.id, u.id));
      console.log(u.businessId ? `Existing user ${u.id} (also in business ${u.businessId}) is now super admin` : `User ${u.id} is super admin`);
    }

    if (args.includes("--revoke-others")) {
      const revoked = await db.update(schema.users).set({ isSuperAdmin: false })
        .where(and(eq(schema.users.isSuperAdmin, true), ne(schema.users.authUserId, authId!)))
        .returning({ id: schema.users.id, username: schema.users.username });
      console.log(revoked.length ? `No longer super admin: ${revoked.map((r) => `${r.username} (#${r.id})`).join(", ")}` : "No other super admins");
    }
  } finally {
    await client.end();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
