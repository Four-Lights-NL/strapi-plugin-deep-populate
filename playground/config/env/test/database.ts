import path from "node:path"

// The tests use SQLite, unless a disposable MySQL database is passed explicitly. They change and empty its tables, so
// the `DATABASE_*` variables do not enable it, and its name has to end with `_test`.
const getMysqlDatabase = (env) => {
  const database = env("TEST_MYSQL_DATABASE")
  if (database && !database.endsWith("_test"))
    throw new Error(
      `TEST_MYSQL_DATABASE must be a disposable database with a name ending in "_test", got "${database}"`,
    )
  return database
}

module.exports = ({ env }) => ({
  runMigrations: false,
  forceMigrations: false,
  connection: getMysqlDatabase(env)
    ? {
        client: "mysql",
        connection: {
          host: env("TEST_MYSQL_HOST", "127.0.0.1"),
          port: env.int("TEST_MYSQL_PORT", 3306),
          database: env("TEST_MYSQL_DATABASE"),
          user: env("TEST_MYSQL_USER", "root"),
          password: env("TEST_MYSQL_PASSWORD"),
          allowPublicKeyRetrieval: true,
        },
      }
    : {
        client: "sqlite",
        connection: {
          filename: env("DATABASE_FILENAME", path.resolve(".tmp/test.db")),
        },
        useNullAsDefault: true,
        debug: false,
      },
})
