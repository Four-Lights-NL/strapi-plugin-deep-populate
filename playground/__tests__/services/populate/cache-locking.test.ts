import { setupStrapi, strapi, teardownStrapi } from "../../helpers/strapi"

/**
 * Checks on a real MySQL that invalidating many dependents does not block unrelated cache writes.
 * Skipped unless a disposable database is passed. The cache table in it is emptied:
 *
 *   docker run --rm -d -p 3306:3306 -e MYSQL_ROOT_PASSWORD=test -e MYSQL_DATABASE=deep_populate_test mysql:8.4
 *   TEST_MYSQL_DATABASE=deep_populate_test TEST_MYSQL_PASSWORD=test npx vitest run cache-locking
 */
describe.skipIf(!process.env.TEST_MYSQL_DATABASE)("cache locking on MySQL", () => {
  const cacheUid = "plugin::deep-populate.cache" as const
  const contentType = "api::section.section" as const
  const dependents = 4000

  let table: string
  let configSpy: Awaited<ReturnType<typeof setupStrapi>>["configSpy"]

  beforeAll(async () => {
    configSpy = (await setupStrapi({ useCache: true })).configSpy
    table = strapi.db.metadata.get(cacheUid).tableName
  }, 120000)

  afterAll(async () => {
    configSpy?.mockRestore()
    await teardownStrapi()
  })

  // Every measurement needs a fresh table: a large delete that was just rolled back can change the next query plans
  const seedCache = async (documentId: string, total: number) => {
    const knex = strapi.db.connection
    await knex.raw("TRUNCATE TABLE ??", [table])
    const rows = Array.from({ length: total }, (_, i) => ({
      document_id: `entry-${i}`,
      hash: `hash-${i}`,
      params: JSON.stringify({ contentType, documentId: `entry-${i}`, status: "published" }),
      populate: JSON.stringify({ __deepPopulated: true }),
      dependencies: i % (total / dependents) === 0 ? `${contentType},${documentId}` : "unrelated",
    }))
    await knex.batchInsert(table, rows, 1000)
    await knex.raw("ANALYZE TABLE ??", [table])
  }

  // Runs a write on its own connection and rolls it back
  const tryWrite = async (write: (trx) => Promise<unknown>) => {
    const trx = await strapi.db.connection.transaction()
    try {
      await trx.raw("SET SESSION innodb_lock_wait_timeout = 1")
      await write(trx)
      return "ok"
    } catch (error) {
      if (error.code === "ER_LOCK_WAIT_TIMEOUT") return "blocked"
      throw error
    } finally {
      await trx.raw("SET SESSION innodb_lock_wait_timeout = DEFAULT")
      await trx.rollback()
    }
  }

  // Runs `action` in a transaction and, while that is still open, inspects its locks and tries unrelated cache writes
  const measure = async (action: () => Promise<unknown>) => {
    const knex = strapi.db.connection
    const unrelated = await knex(table).where({ dependencies: "unrelated" }).orderBy("id", "desc").first("id")
    const plans: string[] = []
    const queryBuilder = strapi.db.query(cacheUid)
    const deleteMany = strapi.db.entityManager.deleteMany.bind(strapi.db.entityManager)

    return await strapi.db.transaction(async ({ trx }) => {
      const deleteSpy = vitest.spyOn(queryBuilder, "deleteMany").mockImplementation(async (params) => {
        // Explain the SQL that Strapi generates for this delete, in the state it is about to run in
        const { sql, bindings } = strapi.db.entityManager
          .createQueryBuilder(cacheUid)
          .init(params)
          .delete()
          .getKnexQuery()
          .toSQL()
        const [[plan]] = await trx.raw(`EXPLAIN ${sql}`, bindings)
        plans.push(`${plan.type}/${plan.key}`)
        return await deleteMany(cacheUid, params)
      })

      try {
        const start = performance.now()
        await action()
        const duration = Math.round(performance.now() - start)

        const [[{ locks }]] = await knex.raw(
          `SELECT COUNT(*) AS locks FROM performance_schema.data_locks
           WHERE lock_type = 'RECORD' AND object_schema = DATABASE() AND object_name = ?`,
          [table],
        )
        const update = await tryWrite((other) => other(table).where({ id: unrelated.id }).update({ params: "{}" }))
        const insert = await tryWrite((other) => other(table).insert({ document_id: "new", hash: "new", params: "{}" }))

        return { plans, locks: Number(locks), update, insert, duration }
      } finally {
        deleteSpy.mockRestore()
      }
    })
  }

  const report = (name: string, { plans, ...result }: Awaited<ReturnType<typeof measure>>) =>
    console.info(name, { plans: [...new Set(plans)], batches: plans.length, ...result })

  it.each([8000, 20000])("should not block other cache writes when publishing (4000 of %i match)", async (total) => {
    const { documentId } = await strapi
      .documents(contentType)
      .create({ data: { name: `shared-${total}-${Date.now()}` } })
    await seedCache(documentId, total)

    const result = await measure(() => strapi.documents(contentType).publish({ documentId }))
    report(`publish, ${dependents} of ${total}`, result)

    expect(await strapi.db.query(cacheUid).count({ where: { dependencies: { $contains: documentId } } })).toBe(0)
    expect(result.plans).toEqual(Array(20).fill("range/PRIMARY"))
    expect(result.locks).toBeLessThan(total)
    expect(result).toMatchObject({ update: "ok", insert: "ok" })
  })

  // Proves that the measurement above can detect blocking
  it("should detect that one large delete by documentId blocks other cache writes", async () => {
    await seedCache("shared", 8000)
    const entries = await strapi.db.query(cacheUid).findMany({ where: { dependencies: { $contains: "shared" } } })

    const result = await measure(() =>
      strapi.db
        .query(cacheUid)
        .deleteMany({ where: { documentId: { $in: entries.map(({ documentId }) => documentId) } } }),
    )
    report("single delete, 4000 of 8000", result)

    expect(result).toMatchObject({ plans: ["ALL/null"], update: "blocked", insert: "blocked" })
  })
})
