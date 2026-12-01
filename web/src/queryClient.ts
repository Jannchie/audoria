import { QueryClient } from '@tanstack/vue-query'

// One client for the app, so code outside components (the router's guards)
// reads the same cache the pages do.
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 30_000,
    },
  },
})
