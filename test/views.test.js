import { describe, it, expect, vi } from "vitest"
import { flushPromises, mount } from "@vue/test-utils"
import { ItemDetails } from "jskos-vue"
import { Tab } from "jskos-vue-tabs"
import { createMemoryHistory, createRouter } from "vue-router"

const mockResponse = {
  "/": [{
    uri: "http://example.org/scheme",
  }],
}

global.fetch = vi.fn((path /*, { headers } */) => {
  return Promise.resolve({
    json: () => Promise.resolve(mockResponse[path]),
  })
})

describe("HomeView", () => {
  it("should be a Vue component", async () => {
    const HomeView = (await import("@/views/HomeView.vue")).default
    expect(HomeView).toBeDefined()
    expect(typeof HomeView).toBe("object")
  })
})

describe("ItemView", () => {
  it("should be a Vue component", async () => {
    const ItemView = (await import("@/views/ItemView.vue")).default
    expect(ItemView).toBeDefined()
    expect(typeof ItemView).toBe("object")
  })

  it("renders qualified dates in ItemDetails afterTabs with inspector metadata", async () => {
    const store = await import("@/store.js")
    const ItemView = (await import("@/views/ItemView.vue")).default
    await store.schemeFetchPromise

    const uri = "https://example.com/dated-item"
    const dateProperty = "https://example.com/born"
    const previousSchemes = store.state.schemes
    const previousConcepts = store.state.concepts
    store.state.schemes = [{
      uri: "http://example.org/scheme",
      prefLabel: { en: "Test scheme" },
      topConcepts: [],
    }]
    store.state.concepts = {
      [uri]: {
        uri,
        prefLabel: { en: "Dated item" },
        ancestors: [],
        narrower: [],
        qualifiedDates: {
          [dateProperty]: [{
            date: "2000-01-01",
            source: [{ prefLabel: { en: "Birth register" } }],
          }],
        },
        [store.detailsLoadedKey]: store.detailsLoadedStates.allData,
      },
      [dateProperty]: {
        uri: dateProperty,
        prefLabel: { en: "Born" },
        _registry: {},
        [store.detailsLoadedKey]: store.detailsLoadedStates.allData,
      },
    }

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/:voc", component: ItemView }],
    })
    await router.push({ path: "/scheme", query: { uri } })
    await router.isReady()

    let wrapper
    try {
      wrapper = mount(ItemView, {
        global: {
          plugins: [router],
          components: { ItemDetails, Tab },
          mocks: { $t: key => key },
          stubs: {
            ItemSuggest: true,
            ConceptTree: true,
            LoadingIndicator: true,
            ItemTechnicalView: true,
          },
        },
      })
      await flushPromises()

      const details = wrapper.get(".jskos-vue-itemDetails")
      expect(details.get(".jskos-vue-qualifiedStatements").text()).toContain("2000-01-01")
      expect(details.get(`a[href="${dateProperty}"]`).text()).toBe("Born")

      const dateRow = details.get(".jskos-vue-qualifiedStatements-row")
      await dateRow.get("button").trigger("click")
      expect(details.get(".jskos-vue-qualifiedStatements-inspector").text()).toContain("Birth register")
    } finally {
      wrapper?.unmount()
      store.state.schemes = previousSchemes
      store.state.concepts = previousConcepts
    }
  })
})

const item = {
  uri: "https://example.com/DT",
  notation: ["DT"],
  prefLabel: { en: "Detailed Item" },
}

describe("ItemDetails slots", () => {
  it("renders afterTabs content in flat mode", () => {
    const wrapper = mount(ItemDetails, {
      props: {
        item,
        flat: true,
      },
      slots: {
        afterTabs: "<div>AFTER TABS CONTENT</div>",
      },
      global: {
        components: { Tab },
      },
    })

    expect(wrapper.text()).toContain("AFTER TABS CONTENT")
  })

  it("does not render plain inline additionalTabs content in flat mode", () => {
    const wrapper = mount(ItemDetails, {
      props: {
        item,
        flat: true,
      },
      slots: {
        additionalTabs: "<div>ADDITIONAL TABS CONTENT</div>",
      },
      global: {
        components: { Tab },
      },
    })

    expect(wrapper.text()).not.toContain("ADDITIONAL TABS CONTENT")
  })

  it("renders additionalTabs when used as a real tab in tab mode", () => {
    const wrapper = mount(ItemDetails, {
      props: {
        item,
        flat: false,
      },
      slots: {
        additionalTabs: `
        <Tab title="Extra">
          <div>ADDITIONAL TAB CONTENT</div>
        </Tab>
      `,
      },
      global: {
        components: { Tab },
      },
    })

    expect(wrapper.text()).toContain("ADDITIONAL TAB CONTENT")
  })
})
