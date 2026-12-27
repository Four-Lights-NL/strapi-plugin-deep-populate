import type { Core, Modules } from "@strapi/strapi"

import chunk from "lodash/chunk"
import get from "lodash/get"
import isEmpty from "lodash/isEmpty"
import isEqual from "lodash/isEqual"

import type { Config } from "../config"
import type { PopulateParams } from "./populate"

import { isUniqueConstraintError } from "../utils/isUniqueConstraintError"
import log from "../utils/log"
import { majorMinorVersion } from "../utils/version"
import { getConfig } from "./deep-populate/utils"

type SetPopulateParams = PopulateParams &
  Modules.Documents.Params.Pick<PopulateParams["contentType"], "populate"> & { dependencies: string[] }

const DELETE_BATCH_SIZE = 200

const isEqualConfig = (lhs: object, rhs: object) => {
  const cleanedLhs = JSON.parse(JSON.stringify(lhs))
  const cleanedRhs = JSON.parse(JSON.stringify(rhs))
  return isEqual(cleanedLhs, cleanedRhs)
}

const getHash = (params: PopulateParams) => {
  return `${majorMinorVersion}-${params.contentType}-${params.documentId}-${params.locale}-${params.status}`
}

const isValid = (entry: Modules.Documents.AnyDocument, params: PopulateParams) => {
  if (entry && !isEmpty(entry.populate) && get(entry.populate, "__deepPopulated", false)) {
    const cachedConfig = entry.populate.__deepPopulateConfig
    const currentConfig = getConfig(params)
    return isEqualConfig(cachedConfig, currentConfig)
  }
  return false
}

export default ({ strapi }: { strapi: Core.Strapi }) => ({
  async get(params: PopulateParams) {
    const entry = await strapi
      .documents("plugin::deep-populate.cache")
      .findFirst({ filters: { hash: { $eq: getHash(params) } } })
    return isValid(entry, params) ? entry.populate : null
  },
  async set({ populate, dependencies, ...params }: SetPopulateParams) {
    const documentService = strapi.documents("plugin::deep-populate.cache")
    const hash = getHash(params)
    const data = { populate, dependencies: dependencies.join(",") } as Partial<
      Modules.Documents.Params.Data.Input<"plugin::deep-populate.cache">
    >

    try {
      const existing = await documentService.findFirst({ filters: { hash: { $eq: hash } } })

      if (existing) {
        return await documentService.update({ documentId: existing.documentId, data })
      }

      return await documentService.create({ data: { hash, params, ...data } })
    } catch (error: unknown) {
      // Guard against the rare race condition where two concurrent requests both
      // see no entry and both attempt to create — one will hit a duplicate key error.
      if (isUniqueConstraintError(error)) {
        const entry = await documentService.findFirst({ filters: { hash: { $eq: hash } } })
        if (entry) {
          return await documentService.update({ documentId: entry.documentId, data })
        }
      }

      log.error("Failed to save cached entry", error)
    }
  },
  async clear(params: PopulateParams) {
    const entry = await strapi
      .documents("plugin::deep-populate.cache")
      .findFirst({ filters: { hash: { $eq: getHash(params) } } })

    let retval = null

    if (entry) {
      retval = await strapi.documents("plugin::deep-populate.cache").delete({ documentId: entry.documentId })
    }

    await this.refreshDependents(params.documentId)
    return retval
  },

  async refreshDependents(documentId: string, status?: "draft" | "published" | undefined) {
    // Get all cached entries that are dependent on the document
    let entries = await strapi
      .documents("plugin::deep-populate.cache")
      .findMany({ filters: { dependencies: { $contains: documentId } }, fields: ["documentId", "params"] })

    // Filter on requested status
    if (status !== undefined) entries = entries.filter((entry) => entry.params.status === status)

    // Delete the cached entries by primary key in sequential batches. With one large delete, MySQL can choose a full
    // table scan, which locks every scanned row until the surrounding transaction ends.
    let deletedCount = 0
    for (const batch of chunk(entries, DELETE_BATCH_SIZE)) {
      const deleted = await strapi.db.query("plugin::deep-populate.cache").deleteMany({
        where: {
          id: { $in: batch.map((x) => x.id) },
        },
      })
      deletedCount += deleted.count
    }

    if (deletedCount !== entries.length)
      console.error(`Deleted count ${deletedCount} does not match entries count ${entries.length}`)

    const { cacheOptions } = strapi.config.get("plugin::deep-populate") as Config
    if (cacheOptions?.warmOnWrite !== true) return

    const batchSize = 5
    for (let i = 0; i < entries.length; i += batchSize) {
      const batch = entries.slice(i, i + batchSize)
      await Promise.all(batch.map((entry) => strapi.service("plugin::deep-populate.populate").get(entry.params)))
    }
  },
})
