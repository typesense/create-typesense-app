<script setup lang="ts">
import { authorOrder, facetOrder } from '../facetOrder'
import { renderSlider, type SliderState } from '../slider'
import type { Directive } from 'vue'
import { computed } from 'vue'
import {
  AisConfigure,
  AisHits,
  AisPagination,
  AisNumericMenu,
  AisRangeInput,
  AisRefinementList,
  AisSortBy,
  AisStats,
} from 'vue-instantsearch/vue3/es'
import { label, type Collection } from '../typesense'
import DocumentHit from './DocumentHit.vue'

/** One collection with its own facets: the home page when only one is selected. */
const props = defineProps<{ collection: Collection; showBack: boolean }>()

const ranges = computed(() => props.collection.search.ranges ?? [])
const sidebar = computed(() => props.collection.search.facets.length > 0 || ranges.value.length > 0)
// The adapter reads the sort from the index name: <collection>/sort/<sort_by>.
const sortItems = computed(() =>
  (props.collection.search.sort ?? []).map(({ label: text, by }) => ({
    label: text,
    value: by === null ? props.collection.name : `${props.collection.name}/sort/${by}`,
  })),
)
// Vue InstantSearch exposes named bounds instead of a tuple.
type Limits = { min?: number; max?: number }
const vSlider: Directive<HTMLElement, {
  field: string; heading: string; type: string; range: Limits; bounds: Limits; canRefine: boolean
  refine: (bounds: Limits) => void
}> = (element, { value }) => {
  const { field, heading, type, range, bounds, canRefine, refine } = value
  const state: SliderState = {
    range, canRefine, start: [bounds.min, bounds.max],
    refine: ([min, max]) => refine({ min, max }),
  }
  renderSlider(element, heading, type, state, field)
}
</script>

<template>
  <AisConfigure :hits-per-page.camel="collection.search.perPage ?? 20" />
  <a v-if="showBack" href="/" class="link back">← All collections</a>
  <div :class="{ layout: sidebar }">
    <aside v-if="sidebar" class="sidebar">
      <section v-for="field in collection.search.facets" :key="field">
        <h2 class="facet-heading">{{ label(field) }}</h2>
        <AisRefinementList
          :attribute="field"
          :transform-items.camel="field === 'authors' ? authorOrder : facetOrder"
          :limit="8"
          searchable
          :searchable-placeholder="`Filter ${label(field).toLowerCase()}`"
        />
      </section>
      <section v-for="{ field, label: heading, type, stars } in ranges" :key="field">
        <h2 class="facet-heading">{{ heading }}</h2>
        <AisNumericMenu
          v-if="stars"
          :attribute="field"
          :items="[{ label: 'All' }, { label: '4 stars & Up', start: 4 }]"
          v-slot="{ items, refine }"
        >
          <button
            v-if="items.length === 2"
            type="button"
            class="ratingToggle"
            aria-label="4 stars &amp; Up"
            :aria-pressed="items[1].isRefined"
            @click="refine(items[1].isRefined ? items[0].value : items[1].value)"
          >
            &amp; Up
          </button>
        </AisNumericMenu>
        <AisRangeInput
          v-else
          :attribute="field"
          :precision="type === 'float' ? 18 : 0"
          v-slot="{ range, currentRefinement: bounds, refine, canRefine }"
        >
          <div class="dualRange" v-slider="{ field, heading, type, range, bounds, refine, canRefine }"></div>
        </AisRangeInput>
      </section>
    </aside>

    <section>
      <div class="results-bar">
        <AisStats />
        <!-- biome-ignore lint/a11y/noLabelWithoutControl: InstantSearch renders the nested select -->
        <label v-if="sortItems.length > 1" class="sortControl">
          <span>Sort by:</span>
          <AisSortBy :items="sortItems" />
        </label>
      </div>
      <AisHits>
        <template #default="{ items }">
          <ul class="hit-list">
            <li v-for="item in items" :key="item.objectID">
              <DocumentHit :hit="item" :search="collection.search" />
            </li>
          </ul>
        </template>
      </AisHits>
      <AisPagination :padding="2" />
    </section>
  </div>
</template>
