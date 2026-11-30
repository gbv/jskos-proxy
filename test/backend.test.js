// @vitest-environment node

import { describe, it, expect, vi } from "vitest"

import { ApiBackend } from "../src/server/backend.js"

const scheme = (uri, data = {}) => ({
  uri,
  prefLabel: { en: uri },
  ...data,
})

// Each backend gets a sequence of responses; every reload consumes the next
// value, and the final value is reused for later reloads.
const makeBackend = sequences => {
  const calls = {}
  const bases = Object.keys(sequences)

  return new ApiBackend(bases.join(","), () => {}, {
    initializeRegistry: ({ status }) => {
      const base = status.replace(/status$/, "")
      calls[base] ??= 0

      return {
        _api: { status },
        getSchemes: async () => {
          const values = sequences[base]
          const value = values[Math.min(calls[base]++, values.length - 1)]

          if (value instanceof Error) {
            throw value
          }

          return value
        },
      }
    },
    repeat: () => {},
  })
}

describe("ApiBackend scheme refresh", () => {
  it("keeps cached schemes for a registry when a later refresh fails", async () => {
    const backend = makeBackend({
      "https://api.dante.gbv.de/": [
        [scheme("http://uri.gbv.de/terminology/bk/")],
        new Error("DANTE unavailable"),
      ],
      "https://coli-conc.gbv.de/api/": [
        [scheme("http://uri.gbv.de/terminology/coli/")],
        [scheme("http://uri.gbv.de/terminology/coli/"), scheme("http://uri.gbv.de/terminology/new/")],
      ],
    })

    // In production the repeat callback publishes reloadSchemes() into backend.schemes.
    backend.schemes = await backend.reloadSchemes()
    const refreshed = await backend.reloadSchemes()

    expect(refreshed.map(s => s.uri)).toEqual([
      "http://uri.gbv.de/terminology/bk/",
      "http://uri.gbv.de/terminology/coli/",
      "http://uri.gbv.de/terminology/new/",
    ])
  })

  it("keeps cached schemes when a registry refresh returns no usable schemes", async () => {
    const backend = makeBackend({
      "https://api.dante.gbv.de/": [
        [scheme("http://uri.gbv.de/terminology/bk/")],
        [scheme("http://uri.gbv.de/terminology/bk/", { concepts: [] })],
      ],
    })

    // Publish the initial load so the next reload is treated as a refresh with cache.
    backend.schemes = await backend.reloadSchemes()
    const refreshed = await backend.reloadSchemes()

    expect(refreshed.map(s => s.uri)).toEqual(["http://uri.gbv.de/terminology/bk/"])
  })

  it("logs when a cached registry recovers with fresh schemes", async () => {
    const calls = {}
    const logs = []
    const backend = new ApiBackend("https://api.dante.gbv.de/", message => logs.push(message), {
      initializeRegistry: ({ status }) => {
        const base = status.replace(/status$/, "")
        calls[base] ??= 0

        return {
          _api: { status },
          getSchemes: async () => {
            calls[base] += 1

            if (calls[base] === 1) {
              return [scheme("http://uri.gbv.de/terminology/bk/")]
            }
            if (calls[base] === 2) {
              throw new Error("DANTE unavailable")
            }
            return [
              scheme("http://uri.gbv.de/terminology/bk/"),
              scheme("http://uri.gbv.de/terminology/license/"),
            ]
          },
        }
      },
      repeat: () => {},
    })

    // First publish succeeds, second reload falls back to cache, third reload recovers.
    backend.schemes = await backend.reloadSchemes()
    backend.schemes = await backend.reloadSchemes()
    const refreshed = await backend.reloadSchemes()

    expect(refreshed.map(s => s.uri)).toEqual([
      "http://uri.gbv.de/terminology/bk/",
      "http://uri.gbv.de/terminology/license/",
    ])
    expect(logs).toContain("ApiBackend: https://api.dante.gbv.de/status recovered; replacing cached schemes with 2 fresh schemes.")
  })

  it("does not publish a partial initial load when a registry fails without cache", async () => {
    const backend = makeBackend({
      "https://api.dante.gbv.de/": [
        new Error("DANTE unavailable"),
      ],
      "https://coli-conc.gbv.de/api/": [
        [scheme("http://uri.gbv.de/terminology/coli/")],
      ],
    })

    await expect(backend.reloadSchemes()).rejects.toThrow("DANTE unavailable")
  })

  it("passes the API base URL when creating ConceptApi registries", () => {
    let registryConfig
    const backend = new ApiBackend("https://api.dante.gbv.de/", () => {}, {
      initializeRegistry: config => {
        registryConfig = config
        return {
          _api: { api: config.api, status: config.status },
          getSchemes: async () => [],
        }
      },
      repeat: () => {},
    })

    backend.createRegistries()

    expect(registryConfig).toEqual({
      provider: "ConceptApi",
      api: "https://api.dante.gbv.de/",
      status: "https://api.dante.gbv.de/status",
    })
  })
})

const conceptBases = ["https://first.example/", "https://second.example/", "https://third.example/"]
const conceptUri = "http://example.org/concepts/item"

const makeConceptBackend = (preferredIndex) => {
  const backend = new ApiBackend(conceptBases.join(","), () => {}, {
    initializeRegistry: ({ status }) => ({
      _api: { status },
      _defaultParams: {},
      getConcepts: vi.fn().mockResolvedValue([]),
    }),
    repeat: () => {},
  })
  const registries = backend.createRegistries()
  backend.registries = registries
  backend.schemes = preferredIndex === undefined ? [] : [{
    notationFromUri: uri => uri === conceptUri ? "item" : undefined,
    _registry: registries[preferredIndex],
  }]
  return { backend, registries }
}

describe("ApiBackend concept resolution", () => {
  it("tries the matching scheme registry first and stops after a result", async () => {
    const { backend, registries } = makeConceptBackend(1)
    const result = { uri: conceptUri }
    registries[1].getConcepts.mockResolvedValue([result])

    expect(await backend.getConcept(conceptUri)).toBe(result)
    expect(registries[1].getConcepts).toHaveBeenCalledOnce()
    expect(registries[0].getConcepts).not.toHaveBeenCalled()
    expect(registries[2].getConcepts).not.toHaveBeenCalled()
  })

  it("resolves without a matching namespace in configured priority order", async () => {
    const { backend, registries } = makeConceptBackend()
    const result = { uri: conceptUri }
    registries[1].getConcepts.mockResolvedValue([result])

    expect(await backend.getConcept(conceptUri)).toBe(result)
    expect(registries[0].getConcepts).toHaveBeenCalledOnce()
    expect(registries[1].getConcepts).toHaveBeenCalledOnce()
    expect(registries[2].getConcepts).not.toHaveBeenCalled()
    expect(registries[0].getConcepts.mock.invocationCallOrder[0])
      .toBeLessThan(registries[1].getConcepts.mock.invocationCallOrder[0])
  })

  it("falls back after an empty preferred response and uses each registry's properties", async () => {
    const { backend, registries } = makeConceptBackend(1)
    const result = { uri: conceptUri }
    registries[1]._defaultParams.properties = "preferred"
    registries[0]._defaultParams.properties = "fallback"
    registries[0].getConcepts.mockResolvedValue([result])

    expect(await backend.getConcept(conceptUri)).toBe(result)
    expect(registries[1].getConcepts).toHaveBeenCalledWith({
      concepts: [{ uri: conceptUri }],
      params: { properties: "preferred,broader,ancestors,narrower" },
    })
    expect(registries[0].getConcepts).toHaveBeenCalledWith({
      concepts: [{ uri: conceptUri }],
      params: { properties: "fallback,broader,ancestors,narrower" },
    })
    expect(registries[1].getConcepts.mock.invocationCallOrder[0])
      .toBeLessThan(registries[0].getConcepts.mock.invocationCallOrder[0])
    expect(registries[2].getConcepts).not.toHaveBeenCalled()
  })

  it("falls back after a registry error", async () => {
    const { backend, registries } = makeConceptBackend()
    const result = { uri: conceptUri }
    registries[0].getConcepts.mockRejectedValue(new Error("first unavailable"))
    registries[1].getConcepts.mockResolvedValue([result])

    expect(await backend.getConcept(conceptUri)).toBe(result)
    expect(registries[0].getConcepts).toHaveBeenCalledOnce()
    expect(registries[1].getConcepts).toHaveBeenCalledOnce()
    expect(registries[2].getConcepts).not.toHaveBeenCalled()
  })

  it("deduplicates API bases when a scheme refers to an older registry instance", async () => {
    const { backend, registries } = makeConceptBackend(1)
    const preferred = registries[1]
    const current = backend.createRegistries()
    backend.registries = current
    const result = { uri: conceptUri }
    current[2].getConcepts.mockResolvedValue([result])

    expect(preferred).not.toBe(current[1])
    expect(await backend.getConcept(conceptUri)).toBe(result)
    expect(preferred.getConcepts).toHaveBeenCalledOnce()
    expect(current[0].getConcepts).toHaveBeenCalledOnce()
    expect(current[1].getConcepts).not.toHaveBeenCalled()
    expect(current[2].getConcepts).toHaveBeenCalledOnce()
  })

  it("returns null when every registry returns an empty response", async () => {
    const { backend, registries } = makeConceptBackend()

    expect(await backend.getConcept(conceptUri)).toBeNull()
    for (const registry of registries) {
      expect(registry.getConcepts).toHaveBeenCalledOnce()
    }
  })

  it("propagates the first error if no registry resolves the concept", async () => {
    const { backend, registries } = makeConceptBackend(1)
    const firstError = new Error("preferred unavailable")
    registries[1].getConcepts.mockRejectedValue(firstError)
    registries[0].getConcepts.mockRejectedValue(new Error("first unavailable"))
    registries[2].getConcepts.mockRejectedValue(new Error("third unavailable"))

    await expect(backend.getConcept(conceptUri)).rejects.toBe(firstError)
    for (const registry of registries) {
      expect(registry.getConcepts).toHaveBeenCalledOnce()
    }
  })

  it("passes an explicit deprecated concept URI to a fallback registry", async () => {
    const deprecatedUri = "http://uri.gbv.de/terminology/prizepapers_lading/1b6398db-fc61-45f8-b325-e96666f4505b"
    const canonicalUri = "http://uri.gbv.de/terminology/prizepapers_lading_type/1b6398db-fc61-45f8-b325-e96666f4505b"
    const { backend, registries } = makeConceptBackend()
    const result = { uri: canonicalUri, identifier: [deprecatedUri] }
    registries[1].getConcepts.mockResolvedValue([result])

    expect(await backend.getConcept(deprecatedUri)).toBe(result)
    expect(registries[1].getConcepts).toHaveBeenCalledWith({
      concepts: [{ uri: deprecatedUri }],
      params: { properties: "broader,ancestors,narrower" },
    })
  })
})
