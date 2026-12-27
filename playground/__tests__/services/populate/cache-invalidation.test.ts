import type { UID } from "@strapi/strapi"

import type { UnwrapPromise } from "../../helpers/unwrapPromise"

import { setupDocuments } from "../../helpers/setupDocuments"
import { setupStrapi, strapi, teardownStrapi } from "../../helpers/strapi"

describe("cache invalidation", () => {
  const contentType = "api::page.page" as const
  let context: UnwrapPromise<ReturnType<typeof setupDocuments>>

  let originalConfigGet: typeof strapi.config.get
  let configSpy: ReturnType<typeof vitest.spyOn>
  let configContentTypes: Partial<Record<UID.ContentType | "*", any>>
  let omitEmpty: boolean | undefined
  let localizations: boolean | undefined
  let cacheOptions: { warmOnWrite?: boolean } | undefined

  beforeAll(async () => {
    await setupStrapi()

    // Setup config mocking
    originalConfigGet = strapi.config.get
    configSpy = vitest.spyOn(strapi.config, "get")
    configContentTypes = {}
    omitEmpty = false
    localizations = false

    configSpy.mockImplementation((key, defaultValue) => {
      if (key === "plugin::deep-populate") {
        const config = originalConfigGet.call(strapi.config, key, defaultValue)
        return {
          ...(config as object),
          useCache: true,
          replaceWildcard: true,
          localizations,
          omitEmpty,
          contentTypes: configContentTypes,
          cacheOptions,
        }
      }
      return originalConfigGet.call(strapi.config, key, defaultValue)
    })

    // Setup test data
    context = await setupDocuments()
  })

  afterAll(async () => {
    await teardownStrapi()
  })

  beforeEach(async () => {
    configSpy.mockClear()
    // Reset config
    Object.keys(configContentTypes).map((k) => delete configContentTypes[k])
    omitEmpty = false
    localizations = false
  })

  it("should invalidate cache when omitEmpty changes from false to true", async () => {
    // Initial config: omitEmpty = false
    omitEmpty = false

    // First request - populate cache with empty relations included
    const doc1 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify the document has the expected structure with empty relations
    expect(doc1).toHaveProperty("image", null)
    expect(doc1).toHaveProperty("members", [])
    expect(doc1).toHaveProperty("sections")

    // Change config: omitEmpty = true
    omitEmpty = true

    // Second request - should invalidate cache and return new populate without empty relations
    const doc2 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify sections is still populated (has actual data) but empty relations are omitted
    expect(doc2).toHaveProperty("sections")
    // The document should not have image and members fields when omitEmpty is true
    expect(doc2).not.toHaveProperty("image")
    expect(doc2).not.toHaveProperty("members")
  })

  it("should invalidate cache when omitEmpty changes from true to false", async () => {
    // Initial config: omitEmpty = true
    omitEmpty = true

    // First request - populate cache without empty relations
    const doc1 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify empty relations are omitted
    expect(doc1).toHaveProperty("sections")
    expect(doc1).not.toHaveProperty("image")
    expect(doc1).not.toHaveProperty("members")

    // Change config: omitEmpty = false
    omitEmpty = false

    // Second request - should invalidate cache and return new populate with empty relations
    const doc2 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify empty relations are now included
    expect(doc2).toHaveProperty("image", null)
    expect(doc2).toHaveProperty("members", [])
    expect(doc2).toHaveProperty("sections")
  })

  it("should invalidate cache when allow relations changes", async () => {
    omitEmpty = true
    configContentTypes[contentType] = {
      allow: { relations: ["api::section.section"] },
    }

    // First request - should only populate sections
    const doc1 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify sections is populated but other relations are not
    expect(doc1).toHaveProperty("sections")
    for (const section of doc1.sections) {
      expect(section).toHaveProperty("sections")
    }
    expect(doc1).not.toHaveProperty("image")
    expect(doc1).not.toHaveProperty("members")

    // Change config: empty allow list (no relations)
    configContentTypes[contentType] = {
      allow: {},
      deny: { relations: ["api::section.section"] },
    }

    // Second request - should invalidate cache and return no relations
    const doc2 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify no relations are populated
    expect(doc2).toHaveProperty("sections")
    for (const section of doc2.sections) {
      expect(section).not.toHaveProperty("sections")
    }
    expect(doc2).not.toHaveProperty("image")
    expect(doc2).not.toHaveProperty("members")
  })

  it("should invalidate cache when deny relations changes", async () => {
    omitEmpty = false
    configContentTypes[contentType] = {
      deny: { relations: [] },
    }

    // First request - should populate all relations
    const doc1 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify all relations are populated
    expect(doc1).toHaveProperty("sections")

    for (const section of doc1.sections) {
      expect(section).toHaveProperty("sections")
    }

    expect(doc1).toHaveProperty("image", null) // image is empty but should be populated
    expect(doc1).toHaveProperty("members", []) // members is empty but should be populated

    // Change config: deny sections relation
    configContentTypes[contentType] = {
      deny: { relations: ["api::section.section"] },
    }

    // Second request - should invalidate cache and exclude denied relation
    const doc2 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify sections is not populated but other relations are
    expect(doc2).toHaveProperty("sections")

    for (const section of doc2.sections) {
      expect(section).not.toHaveProperty("sections")
    }
    expect(doc2).toHaveProperty("image", null)
    expect(doc2).toHaveProperty("members", [])
  })

  it("should invalidate cache when localizations changes from false to true", async () => {
    // Initial config: localizations = false
    localizations = false

    // First request - should not include localizations
    const doc1 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify localizations is not populated
    expect(doc1).not.toHaveProperty("localizations")
    expect(doc1).toHaveProperty("image", null)

    // Change config: localizations = true
    localizations = true

    // Second request - should invalidate cache and include localizations
    const doc2 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify localizations is now populated
    expect(doc2).toHaveProperty("localizations")
    expect(doc2).toHaveProperty("image", null)
  })

  it("should invalidate cache when localizations changes from true to false", async () => {
    // Initial config: localizations = true
    localizations = true

    // First request - should include localizations
    const doc1 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify localizations is populated
    expect(doc1).toHaveProperty("localizations")
    expect(doc1).toHaveProperty("image", null)

    // Change config: localizations = false
    localizations = false

    // Second request - should invalidate cache and exclude localizations
    const doc2 = await strapi.documents(contentType).findOne({
      documentId: context.page.documentId,
      populate: "*",
    })

    // Verify localizations is not populated
    expect(doc2).not.toHaveProperty("localizations")
    expect(doc2).toHaveProperty("image", null)
  })

  describe("refreshDependents", () => {
    const cacheUid = "plugin::deep-populate.cache" as const
    let deleteSpy: ReturnType<typeof vitest.spyOn>

    const seedEntries = (dependency: string, count: number, status: "draft" | "published" = "published") =>
      strapi.db.query(cacheUid).createMany({
        data: Array.from({ length: count }, (_, i) => {
          const documentId = `${dependency}-${status}-${i}`
          return {
            documentId,
            hash: documentId,
            params: { contentType, documentId, status },
            dependencies: `${contentType},${dependency}`,
          }
        }),
      })
    const findEntries = (dependency: string) =>
      strapi.db.query(cacheUid).findMany({ where: { dependencies: { $contains: dependency } } })
    const refreshDependents = (dependency: string, status?: "draft" | "published") =>
      strapi.service("plugin::deep-populate.cache").refreshDependents(dependency, status)

    beforeEach(() => {
      deleteSpy = vitest.spyOn(strapi.db.query(cacheUid), "deleteMany")
    })

    afterEach(() => {
      deleteSpy.mockRestore()
      cacheOptions = undefined
    })

    it("should delete all dependents by id in sequential batches", async () => {
      await seedEntries("shared-header", 450)
      await seedEntries("unrelated", 5)
      const ids = (await findEntries("shared-header")).map(({ id }) => id)

      const deleteMany = strapi.db.entityManager.deleteMany.bind(strapi.db.entityManager)
      let running = 0
      let maxRunning = 0
      deleteSpy.mockImplementation(async (params) => {
        maxRunning = Math.max(maxRunning, ++running)
        const result = await deleteMany(cacheUid, params)
        running--
        return result
      })
      const errorSpy = vitest.spyOn(console, "error")
      onTestFinished(() => errorSpy.mockRestore())

      await refreshDependents("shared-header")

      const batches = deleteSpy.mock.calls.map(([{ where }]) => where.id?.$in ?? [])
      expect(batches.map((batch) => batch.length)).toEqual([200, 200, 50])
      expect(new Set(batches.flat())).toEqual(new Set(ids))
      expect(maxRunning).toBe(1)
      // The deleted count is compared with the total, not per batch
      expect(errorSpy).not.toHaveBeenCalled()

      expect(await findEntries("shared-header")).toHaveLength(0)
      expect(await findEntries("unrelated")).toHaveLength(5)
    })

    it("should report a deleted count mismatch once, with the total across batches", async () => {
      await seedEntries("count-mismatch", 450)
      const deleteMany = strapi.db.entityManager.deleteMany.bind(strapi.db.entityManager)
      deleteSpy.mockImplementationOnce(async (params) => ({ count: (await deleteMany(cacheUid, params)).count - 1 }))
      const errorSpy = vitest.spyOn(console, "error").mockImplementation(() => {})
      onTestFinished(() => errorSpy.mockRestore())

      await refreshDependents("count-mismatch")

      expect(errorSpy.mock.calls).toEqual([["Deleted count 449 does not match entries count 450"]])
    })

    it("should only delete dependents with the requested status", async () => {
      await seedEntries("shared-footer", 3, "draft")
      await seedEntries("shared-footer", 3, "published")

      await refreshDependents("shared-footer", "draft")

      const remaining = await findEntries("shared-footer")
      expect(remaining.map(({ params }) => params.status)).toEqual(["published", "published", "published"])
    })

    it("should not fail without dependents", async () => {
      await expect(refreshDependents("no-dependents")).resolves.toBeUndefined()
    })

    it("should propagate a failing batch so the surrounding transaction rolls back", async () => {
      await seedEntries("failing-batch", 450)
      const deleteMany = strapi.db.entityManager.deleteMany.bind(strapi.db.entityManager)
      deleteSpy
        .mockImplementationOnce((params) => deleteMany(cacheUid, params))
        .mockRejectedValueOnce(new Error("Lock wait timeout exceeded"))

      await expect(strapi.db.transaction(() => refreshDependents("failing-batch"))).rejects.toThrow(
        "Lock wait timeout exceeded",
      )

      expect(deleteSpy).toHaveBeenCalledTimes(2)
      expect(await findEntries("failing-batch")).toHaveLength(450)
    })

    it("should warm dependents only after all batches are deleted", async () => {
      cacheOptions = { warmOnWrite: true }
      await seedEntries("warmed", 201)
      const remainingAtWarm: number[] = []
      const warmSpy = vitest
        .spyOn(strapi.service("plugin::deep-populate.populate"), "get")
        .mockImplementation(async () => remainingAtWarm.push((await findEntries("warmed")).length))
      onTestFinished(() => warmSpy.mockRestore())

      await refreshDependents("warmed")

      expect(deleteSpy).toHaveBeenCalledTimes(2)
      expect(remainingAtWarm).toEqual(Array(201).fill(0))
    })
  })
})
