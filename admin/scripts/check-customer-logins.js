"use strict";

const { env } = require("@strapi/utils");
const knex = require("knex");
const databaseConfig = require("../config/database");

async function main() {
  const { connection } = databaseConfig({ env });
  if (connection.client !== "postgres") throw new Error("Postgres required");
  const db = knex(connection);
  try {
    const { rows } = await db.transaction((trx) => trx.raw(`
      with accounts as (
        select id, username, nullif(lower(trim(username)), '') as name, nullif(lower(trim(email)), '') as email
        from ??.up_users
      ), logins as (
        select id, name as login from accounts
        union
        select id, email from accounts
      )
      select count(*)::int as users,
        (select count(*)::int from (select username from accounts where username is not null
          group by username having count(*) > 1) duplicates) as "duplicateUsernames",
        (select count(*)::int from (select name from accounts where name is not null
          group by name having count(*) > 1) duplicates) as "normalizedDuplicateUsernames",
        (select count(*)::int from (select email from accounts where email is not null
          group by email having count(*) > 1) duplicates) as "normalizedDuplicateEmails",
        (select count(*)::int from (select login from logins where login is not null
          group by login having count(*) > 1) collisions) as "ambiguousLogins"
      from accounts
    `, [connection.connection.schema]), { readOnly: true });
    console.log(JSON.stringify(rows[0]));
  } finally {
    await db.destroy();
  }
}

main().catch(() => {
  console.error("Customer login preflight failed. Check the Postgres connection and Users & Permissions schema.");
  process.exitCode = 1;
});
