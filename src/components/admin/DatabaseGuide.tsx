import type { ReactNode } from "react";

/**
 * Super admin help: where a business's PostgreSQL address comes from (Supabase, a server of our own) and which field it
 * goes in. The short version beside the address fields is DatabaseHelpPanel.
 */
const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-zebra px-1 py-px font-mono text-[12px]">{children}</code>;
const Pre = ({ children }: { children: string }) => <pre className="overflow-x-auto rounded-md border border-line bg-zebra px-3 py-2 font-mono text-[12px] leading-relaxed">{children}</pre>;
const Steps = ({ children }: { children: ReactNode }) => <ol className="ml-5 flex list-decimal flex-col gap-1.5">{children}</ol>;
function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="gbox flex scroll-mt-[64px] flex-col gap-2 text-[13px] leading-relaxed">
      <h2 className="text-[15px] font-bold">{title}</h2>
      {children}
    </section>
  );
}

const TOC = [
  ["choices", "1. The three places a business's data can live"],
  ["supabase", "2. A Supabase project for the business"],
  ["own-server", "3. Your own PostgreSQL server"],
  ["same-server", "4. PostgreSQL on this same server"],
  ["fields", "5. Which address goes in which field"],
  ["password", "6. Passwords with special characters"],
  ["check", "7. What is checked before anything is created"],
  ["errors", "8. Error messages and what to do"],
  ["after", "9. Later: backups, a new address, moving"],
] as const;

export function DatabaseGuide() {
  return (
    <div className="grid gap-3 lg:grid-cols-[240px_1fr]">
      <nav className="gbox sticky top-[64px] hidden h-fit flex-col gap-1 text-[12.5px] lg:flex">
        <div className="mb-1 font-semibold">On this page</div>
        {TOC.map(([id, label]) => <a key={id} href={`#${id}`} className="rounded px-1.5 py-1 text-ink-soft hover:bg-sel hover:text-ink">{label}</a>)}
      </nav>
      <div className="flex max-w-[860px] flex-col gap-3">
        <Section id="choices" title="1. The three places a business's data can live">
          <p>Each business has one place for its bills, stock, customers and users. The places are listed below, with where you choose each one.</p>
          <table className="dt">
            <thead><tr><th>Choice</th><th>What it means</th><th>Use it for</th></tr></thead>
            <tbody>
              <tr><td className="font-medium">Its own cloud database</td><td>A separate PostgreSQL database that only this business uses. You paste its address. Nothing in it is shared with any other business.</td><td>Most customers. One business can&apos;t see or slow down another, and you can move or back it up on its own.</td></tr>
              <tr><td className="font-medium">This server&apos;s main database</td><td>The business is kept in the platform&apos;s own database, next to the plans and logins. No extra database is needed.</td><td>Trying things out, very small shops, or an installation that serves one company.</td></tr>
              <tr><td className="font-medium">Offline only (desktop)</td><td>No cloud database. Everything stays on the shop&apos;s PCs (the desktop app). The website only keeps its plan and licences.</td><td>Shops without reliable internet. A cloud database can be added later.</td></tr>
            </tbody>
          </table>
          <p>
            <b>Move to its own database</b> (business › Data) is for a business that is in the main database today. It <b>copies</b> the business&apos;s data into the empty database you give, checks every table&apos;s row count, then switches the business&apos;s logins over. Users are paused while it copies, usually for less than a minute. If anything fails, the business stays where it was.
          </p>
          <p>
            The old copy in the main database is <b>kept</b> until you press <b>Remove old copy</b>. Do that only after you have checked the business works in its new database. <b>Export data</b> downloads everything the business has as one file. The desktop app can restore it, so keep one before removing the old copy.
          </p>
        </Section>

        <Section id="supabase" title="2. A Supabase project for the business">
          <p>
            Supabase gives you a hosted PostgreSQL database in a few minutes. Make <b>one project per business</b>.
          </p>
          <p>
            The free plan allows 2 projects per account. Its projects pause after a week of no use, but this app touches every business database every 5 minutes, so they stay awake. For a paying customer, use the <b>Pro</b> plan: it has daily backups and no project limit.
          </p>
          <Steps>
            <li>Go to <b>supabase.com</b> → <b>Start your project</b>, and sign up with GitHub or email. Use the company&apos;s account, not a personal one, so you never lose access.</li>
            <li>Create an <b>organization</b> if asked (e.g. &ldquo;Quikpair customers&rdquo;) and choose its plan.</li>
            <li>
              <b>New project</b>:
              <ul className="ml-5 list-disc">
                <li><b>Name:</b> the business, e.g. <Code>rahman-stores</Code>.</li>
                <li><b>Database password:</b> press <b>Generate a password</b>, then <b>copy it somewhere safe now</b>. You need it in the address, and Supabase shows it only once (you can reset it later under Database settings).</li>
                <li><b>Region:</b> <b>South Asia (Mumbai) — ap-south-1</b>, the same region as the app, so every screen loads fast.</li>
              </ul>
              Press <b>Create new project</b> and wait 1–2 minutes until it shows as ready.
            </li>
            <li>Leave the project <b>empty</b>. Don&apos;t create tables; the app creates them all.</li>
            <li>
              Press <b>Connect</b> at the top of the project page. Under <b>Connection string</b>, choose <b>URI</b>. You will see these addresses:
              <ul className="ml-5 list-disc">
                <li><b>Transaction pooler</b>, port <b>6543</b>: copy this into <i>PostgreSQL address</i>.</li>
                <li><b>Session pooler</b>, port <b>5432</b>, same host: copy this into <i>Direct address</i>. It&apos;s used only to create and update the tables.</li>
                <li><b>Direct connection</b> (<Code>db.&lt;id&gt;.supabase.co</Code>): don&apos;t use it. Without Supabase&apos;s paid IPv4 add-on it only works over IPv6, which our server may not reach.</li>
              </ul>
            </li>
            <li>In both addresses, replace <Code>[YOUR-PASSWORD]</Code> (including the brackets) with the database password from step 3.</li>
          </Steps>
          <p>They look like this. The login is <Code>postgres.&lt;project id&gt;</Code>, not just <Code>postgres</Code>:</p>
          <Pre>{`PostgreSQL address  postgres://postgres.abcdefghijklmnop:MyPassw0rd@aws-0-ap-south-1.pooler.supabase.com:6543/postgres
Direct address      postgres://postgres.abcdefghijklmnop:MyPassw0rd@aws-0-ap-south-1.pooler.supabase.com:5432/postgres`}</Pre>
          <p className="text-ink-soft">Supabase may show <Code>aws-1-…</Code> instead of <Code>aws-0-…</Code>. Copy exactly what it shows. Secure connections (TLS) are switched on automatically; you don&apos;t need to add anything.</p>
        </Section>

        <Section id="own-server" title="3. Your own PostgreSQL server">
          <p>
            One PostgreSQL server can hold many businesses: give each one <b>its own database and its own login</b>. You need PostgreSQL <b>15 or newer</b> that the app server (46.202.164.131) can reach over the internet. Commands for Ubuntu 22.04 / 24.04, run as root on the <b>database</b> server:
          </p>
          <p className="font-semibold">Install PostgreSQL 16 (once per server)</p>
          <Pre>{`apt install -y postgresql-common
/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y
apt install -y postgresql-16`}</Pre>
          <p className="font-semibold">Let the app server connect, over TLS only (once per server)</p>
          <Pre>{`# listen on the network, not only on this machine
sed -i "s/^#\\?listen_addresses.*/listen_addresses = '*'/" /etc/postgresql/16/main/postgresql.conf
# Ubuntu's PostgreSQL has TLS on already (ssl = on). Check:
grep -E '^ssl\\b' /etc/postgresql/16/main/postgresql.conf
systemctl restart postgresql
# firewall: only the app server may reach port 5432
ufw allow from 46.202.164.131 to any port 5432 proto tcp`}</Pre>
          <p className="font-semibold">For each new business: a login and an empty database</p>
          <Pre>{`# pick a name and a long password (letters and digits avoid URL-encoding)
NAME=rahman_stores
PASS=$(openssl rand -hex 24); echo "password: $PASS"

sudo -u postgres psql -c "create role $NAME login password '$PASS';"
sudo -u postgres psql -c "create database $NAME owner $NAME;"
# only the app server, only over TLS, only to its own database
echo "hostssl $NAME $NAME 46.202.164.131/32 scram-sha-256" >> /etc/postgresql/16/main/pg_hba.conf
systemctl reload postgresql`}</Pre>
          <p>The login owns its database, so it can create the tables (since PostgreSQL 15 that includes schema <Code>public</Code>). The address is:</p>
          <Pre>{`postgres://rahman_stores:<password>@db.yourcompany.com:5432/rahman_stores`}</Pre>
          <p>
            Leave <i>Direct address</i> empty, because there is no pooler. TLS is used automatically for any server other than this machine. Its certificate isn&apos;t checked, so Ubuntu&apos;s default certificate works.
          </p>
          <p>
            <b>Back it up.</b> Supabase Pro backs up for you; your own server doesn&apos;t. For example, a nightly cron job: <Code>pg_dump -Fc rahman_stores &gt; /backup/rahman_stores-$(date +%F).dump</Code>, copied off the server.
          </p>
        </Section>

        <Section id="same-server" title="4. PostgreSQL on this same server">
          <p>
            It works, and is the fastest. The address uses <Code>127.0.0.1</Code> and needs no TLS:
          </p>
          <Pre>{`postgres://rahman_stores:<password>@127.0.0.1:5432/rahman_stores`}</Pre>
          <p>
            But this VPS is shared with the Quikpair backend, and the app is limited to 1 core and 4 GB. A database here takes its share from the same 2 cores, and one disk failure loses both. Prefer Supabase or a separate database server. If you do it anyway, create the login and database as in section 3. Leave out the firewall and <Code>hostssl</Code> lines: local connections are allowed by default.
          </p>
        </Section>

        <Section id="fields" title="5. Which address goes in which field">
          <table className="dt">
            <thead><tr><th>Where the database is</th><th>PostgreSQL address</th><th>Direct address</th></tr></thead>
            <tbody>
              <tr><td>Supabase</td><td>Transaction pooler, port 6543</td><td>Session pooler, port 5432</td></tr>
              <tr><td>Own server</td><td><Code>postgres://login:pass@host:5432/db</Code></td><td>empty</td></tr>
              <tr><td>Own server behind PgBouncer</td><td>the PgBouncer address</td><td>the server&apos;s own address (port 5432)</td></tr>
              <tr><td>This same server</td><td><Code>postgres://login:pass@127.0.0.1:5432/db</Code></td><td>empty</td></tr>
            </tbody>
          </table>
          <p className="text-ink-soft">The <i>PostgreSQL address</i> is used for every screen the business opens. The <i>Direct address</i> is used only to create the tables and to update them after a new version. Both are stored encrypted, and only the host name is ever shown again.</p>
        </Section>

        <Section id="password" title="6. Passwords with special characters">
          <p>The address is a URL, so these characters in the password must be written in code form:</p>
          <table className="dt w-auto">
            <thead><tr><th>Character</th><th>Write</th></tr></thead>
            <tbody>{[["@", "%40"], ["#", "%23"], ["/", "%2F"], [":", "%3A"], ["?", "%3F"], ["%", "%25"], ["&", "%26"], ["space", "%20"]].map(([c, e]) => <tr key={c}><td className="font-mono">{c}</td><td className="font-mono">{e}</td></tr>)}</tbody>
          </table>
          <p>Example: the password <Code>Shop@2026#</Code> is written <Code>Shop%402026%23</Code>. Easier still: use a password of only letters and digits.</p>
        </Section>

        <Section id="check" title="7. What is checked before anything is created">
          <p>When you press <b>Create business</b> or <b>Move</b>, the app first connects to the database and makes sure that:</p>
          <ul className="ml-5 list-disc">
            <li>it can connect with that address and password;</li>
            <li>it is PostgreSQL <b>15 or newer</b>;</li>
            <li>the login may <b>create tables</b> in the database and in schema <Code>public</Code>;</li>
            <li>the database is <b>empty</b>, or already holds this same business from an earlier try. The app never writes into a database that has other tables.</li>
          </ul>
          <p>Only then does it create the tables, the business, its first shop and the owner&apos;s login. If something fails half-way, the login and directory rows are removed. Tables it already created stay in that database; you can retry with the same address.</p>
        </Section>

        <Section id="errors" title="8. Error messages and what to do">
          <table className="dt">
            <thead><tr><th>You see</th><th>Do this</th></tr></thead>
            <tbody>
              <tr><td>That isn&apos;t a PostgreSQL address</td><td>It must start with <Code>postgres://</Code> or <Code>postgresql://</Code>. Check that a special character in the password is written in code form (section 6).</td></tr>
              <tr><td>Could not connect: password authentication failed</td><td>Wrong password, or for Supabase the login isn&apos;t <Code>postgres.&lt;project id&gt;</Code>. Reset the password in Supabase (Database settings) and paste again.</td></tr>
              <tr><td>Could not connect: … timeout / ECONNREFUSED</td><td>The server can&apos;t be reached. Own server: <Code>listen_addresses</Code>, the firewall rule and the <Code>pg_hba.conf</Code> line (section 3). Supabase: the project may still be starting, or is paused (Restore it in the dashboard).</td></tr>
              <tr><td>This is Supabase&apos;s Direct connection</td><td>Copy the pooler addresses instead: Transaction pooler (port 6543), and Session pooler (port 5432) for <i>Direct address</i>.</td></tr>
              <tr><td>Could not connect: getaddrinfo ENOTFOUND</td><td>The host name is misspelt, or it&apos;s Supabase&apos;s Direct connection. Use the pooler addresses.</td></tr>
              <tr><td>Could not connect: no pg_hba.conf entry … SSL off</td><td>Own server without TLS. Switch on <Code>ssl = on</Code>, or add <Code>?sslmode=disable</Code> only for a server on a private network.</td></tr>
              <tr><td>PostgreSQL 15 or newer is needed</td><td>Upgrade the server, or use a new Supabase project (always new enough).</td></tr>
              <tr><td>This login can&apos;t create tables in the database</td><td>Make the login the database owner: <Code>alter database &lt;db&gt; owner to &lt;login&gt;;</Code></td></tr>
              <tr><td>This database already has other tables</td><td>Use a new, empty database (a new Supabase project). Nothing in it was changed.</td></tr>
              <tr><td>This database already holds another business</td><td>Each business needs its own database. Create another one.</td></tr>
            </tbody>
          </table>
        </Section>

        <Section id="after" title="9. Later: backups, a new address, moving">
          <ul className="ml-5 flex list-disc flex-col gap-1">
            <li><b>New password or new server.</b> Use business › Data › <b>Change database address</b>. The new address must reach this business&apos;s own data; the data itself isn&apos;t touched.</li>
            <li><b>New version of the app.</b> Every business database is updated on deploy. One that fails shows <i>needs attention</i>; press <b>Update database</b> on its page. One that can&apos;t be reached stays open on the version that is live, with the error on its page.</li>
            <li><b>A copy of everything.</b> Use business › Data › <b>Export data</b>. The file restores in the desktop app.</li>
            <li><b>Moving a business between databases.</b> Today only from the main database into its own. For any other move, restore an Export, or <Code>pg_dump</Code> / <Code>pg_restore</Code> the database, then Change database address.</li>
          </ul>
        </Section>
      </div>
    </div>
  );
}
