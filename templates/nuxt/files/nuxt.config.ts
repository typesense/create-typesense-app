// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  css: ['~/assets/style.css'],
  app: {
    head: {
      title: 'Search | Typesense',
      link: [
        { rel: 'icon', type: 'image/png', href: '/favicon.png' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: '' },
        {
          rel: 'stylesheet',
          href: 'https://fonts.googleapis.com/css2?family=Catamaran:wght@500;600;700&family=Palanquin:wght@400;500;600&display=swap',
        },
      ],
    },
  },
  /**
   * Only what the browser may see. Nuxt fills each key from the matching
   * NUXT_PUBLIC_ variable in .env: typesenseHost from NUXT_PUBLIC_TYPESENSE_HOST.
   * The admin key, TYPESENSE_API_KEY, is not declared, so it stays on the server.
   */
  runtimeConfig: {
    public: {
      typesenseHost: '',
      typesensePort: '',
      typesenseProtocol: '',
      typesenseCollection: '',
      typesenseSearchOnlyApiKey: '',
    },
  },
})
