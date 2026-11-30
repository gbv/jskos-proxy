import express from "express"
import cors from "cors"
import portfinder from "portfinder"
import ViteExpress from "vite-express"
import * as jskos from "jskos-tools"

import config from "../../config/config.js"
import * as rdf from "./rdf.js"
import { initBackend } from "./backend.js"

const app = express()
app.use(cors())
let httpServer

ViteExpress.config({ mode: config.isProduction ? "production" : "development" })

const backend = initBackend({ backend: config.backend, log: config.log, 
  requireConcepts: config.requireConcepts,
  requireConceptsOverrides: config.requireConceptsOverrides })

/**
 * Cleans a given item or array of items by:
 * - Adding a REGISTRY field if applicable
 * - Removing keys starting with "_"
 * - Converting specific properties to URI-only objects
 *
 * @param {Object|Object[]} data - Single item or array of items to clean
 * @returns {Object|Object[]} - Cleaned item(s)
 */
const cleanData = (data, single=true) => {
  const items = Array.isArray(data) ? data : [data]
  let cleanedData = []

  for (const _item of items) {
    const copiedItem = { ..._item }
    
    if (copiedItem._registry) {
      copiedItem.REGISTRY = {
        provider: copiedItem._registry.constructor.providerName,
        status: copiedItem._registry._api.status || `${copiedItem._registry._api.api}status`,
      }
    }

    // Remove keys started with _
    Object.keys(copiedItem).filter(key => key.startsWith("_")).forEach(key => delete copiedItem[key])

    // Replace certain subsets with URI only objects
    ;["ancestors", "broader", "narrower", "inScheme", "topConcepts", "concepts", "topConceptOf"].filter(prop => copiedItem[prop]?.length).forEach(prop => {
      copiedItem[prop] = copiedItem[prop].map(subItem => subItem?.uri ? ({ uri: subItem.uri }) : subItem)
    })

    cleanedData.push(copiedItem)

  }

  return single && cleanedData.length === 1 ? cleanedData[0] : cleanedData
}


const validateFormat = (req, res, next) => {
  const format = req.query.format || rdf.requestFormat(req) || "jsonld"
  if (!["html", "debug"].includes(format) && !rdf.contentTypes[format]) {
    return res.status(400).send({ message: `Serialization format ${format} not supported!` })
  }
  req.format = format
  next()
}

const retrieveURI = (req) => {
  if (req.query.uri) {
    return req.query.uri
  }
  if (req.params.voc && jskos.isValidUri(req.params.voc)) {
    return req.params.voc
  }

  if (req.params.id) {
    return config.namespace + (req.params.voc ? `${req.params.voc}/` : "") + (encodeURIComponent(req.params.id))
  }

  return config.namespace + (req.params.voc ? `${req.params.voc}` : "")
}


const handleRequest = async (req, res, fetchFunction, uri = retrieveURI(req)) => {
  config.info(`Fetching: ${uri}`)

  try {
    const item = await fetchFunction(uri)
    if (!item) {
      return res.status(404).send({ message: `Entity with URI ${uri} not found.` })
    }
    const cleanedItem = cleanData(item)
    if (rdf.contentTypes[req.format] && rdf.contentTypes[req.format] !== "application/json") {
      res.set("Content-Type", rdf.contentTypes[req.format])
      res.send(await rdf.serialize(cleanedItem, rdf.contentTypes[req.format]))
    } else {
      res.json(cleanedItem)
    }
  } catch (error) {
    res.status(500).send({ message: `Error loading data from backend: ${error.message}` })
  }
}


app.get(`${config.namespace.pathname}`, validateFormat, async (req, res, next) => {
  if (req.format === "html") {
    next()
    return
  }  

  if (req.query.uri) {
    return handleRequest(req, res, async uri =>
      await backend.getScheme(uri) || await backend.getConcept(uri),
    )
  }

  const allTheSchemes = await backend.getSchemes() || []
  const allTheSchemesCleaned = cleanData(allTheSchemes,false)

  res.status(200).send(allTheSchemesCleaned)
})


app.get(`${config.namespace.pathname}:voc`, validateFormat, async (req, res, next) => {
  if (req.format === "html") {
    // Refer HTML back to Vite
    next()
    return
  } 

  if (req.params.voc && req.query.uri) {
    // uri is a concept
    handleRequest(req, res, backend.getConcept.bind(backend))
  }  else if (req.params.voc || !config.listing) {
    // uri is a scheme
    handleRequest(req, res, backend.getScheme.bind(backend))
  } 

})

app.get(`${config.namespace.pathname}:voc/:id`, validateFormat, async (req, res, next) => {
  const norm = u => (u && !u.endsWith("/") ? `${u}/` : u)
  const ns = new URL(config.namespace) // e.g. http://uri.gbv.de/terminology/
  const wantBase = norm(new URL(req.params.voc + "/", ns).href)

  let scheme = null
  try {
    scheme = await backend.getScheme(wantBase)
  } catch (e) {
    console.error(e)
  }

  // Canonical scheme URI (for redirects / UI)
  const canonicalBase = norm(scheme?.uri || wantBase)

  // build concept URIs from the *namespace* if available
  const conceptBase = norm(scheme?.namespace || canonicalBase)

  // Encode :id only if it isn’t already percent-encoded
  const rawId  = req.params.id || ""
  const idPart = /%[0-9A-Fa-f]{2}/.test(rawId) ? rawId : encodeURIComponent(rawId)

  // Final target concept URI
  const targetUri = new URL(idPart, conceptBase).href

  if (req.format !== "html") {
    return handleRequest(req, res, backend.getConcept.bind(backend), req.query.uri || targetUri)
  }

  // Build HTML redirects only from local concept namespaces.
  const conceptBaseIsLocal = conceptBase.startsWith(ns.href)

  // Redirect deprecated local concept paths to the current local concept path,
  // but keep already valid local routes unchanged.
  if (conceptBaseIsLocal && norm(wantBase) !== norm(conceptBase)) {
    // Local base path, e.g. "/terminology/"
    const nsPath = ns.pathname

    // Local path of the canonical concept base, e.g. "/terminology/ulbb/"
    const conceptPathname = new URL(conceptBase).pathname

    // Vocabulary part of the local route, e.g. "ulbb/"
    const canonicalVoc = conceptPathname.slice(nsPath.length)

    // Redirect to the canonical local concept route.
    return res.redirect(301, `${nsPath}${canonicalVoc}${idPart}`)
  }

  return next()
})

const startServer = async () => {
  if (config.env == "test") {
    portfinder.basePort = config.port
    config.port = await portfinder.getPortPromise()
  }

  return new Promise(resolve => {
    // TODO: Check if ViteExpress.listen is suitable for production
    httpServer = ViteExpress.listen(app, config.port, () => {
      config.log(`JSKOS proxy ${config.namespace} from ${backend} at http://localhost:${config.port} in ${config.env} mode...`)
      resolve(app)
    })
  })

}

export function closeServer() {
  return new Promise(resolve => {
    if (httpServer?.close) {
      httpServer.close(resolve)
    } else {
      resolve()
    }
  })
}

export const appStarted = startServer()
