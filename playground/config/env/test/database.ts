import path from "node:path"

module.exports = ({ env }) => ({
  runMigrations: false,
  forceMigrations: false,
  // The tests use SQLite, unless a disposable MySQL database is passed explicitly. The `DATABASE_*` variables are
  // ignored on purpose, so the tests can never run against (and empty) a development database.
  connection: env("TEST_MYSQL_DATABASE")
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
