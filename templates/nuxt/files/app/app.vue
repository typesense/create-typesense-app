<template>
  <!--
    The search runs in the browser only. Rendering InstantSearch on the server
    needs its own setup, and the page has nothing to show before the first search.
  -->
  <ClientOnly>
    <SearchApp />
  </ClientOnly>
</template>
